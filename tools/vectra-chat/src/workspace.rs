//! Read-only capacity assessment. Never uploads or deletes anything.
use serde_json::{Value, json};
use std::{ffi::OsStr, path::Path};

const MIN_RESERVE: u64 = 2 * 1024 * 1024 * 1024;

fn disk_policy(total: u64, available: u64) -> (u64, bool) {
    let reserve = MIN_RESERVE.max(total.saturating_mul(15) / 100).min(total);
    (reserve, available < reserve)
}

#[cfg(unix)]
fn measure_disk(path: &Path) -> Result<(u64, u64), &'static str> {
    use std::{ffi::CString, mem::MaybeUninit, os::unix::ffi::OsStrExt};
    let path = CString::new(path.as_os_str().as_bytes()).map_err(|_| "Invalid workspace path.")?;
    let mut stats = MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: path is NUL-terminated and stats is writable for the libc call.
    if unsafe { libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) } != 0 {
        return Err("Could not measure disk capacity for this workspace.");
    }
    // SAFETY: a successful statvfs initialized every field we read.
    let stats = unsafe { stats.assume_init() };
    let block_size = if stats.f_frsize == 0 {
        stats.f_bsize
    } else {
        stats.f_frsize
    };
    let bytes =
        |blocks| u64::try_from(u128::from(block_size) * u128::from(blocks)).unwrap_or(u64::MAX);
    Ok((bytes(stats.f_blocks), bytes(stats.f_bavail)))
}

#[cfg(not(unix))]
fn measure_disk(_: &Path) -> Result<(u64, u64), &'static str> {
    Err("Workspace capacity reporting requires a Unix-like system.")
}

fn fits_budget(total: u64, available: u64, additional: u64) -> bool {
    let (reserve, below_reserve) = disk_policy(total, available);
    !below_reserve && additional <= available.saturating_sub(reserve)
}

pub(crate) fn require_budget(path: &OsStr, additional: u64) -> Result<(), &'static str> {
    let (total, available) = measure_disk(Path::new(path))?;
    if !fits_budget(total, available, additional) {
        return Err("Insufficient local disk for that job after reserving workspace headroom.");
    }
    Ok(())
}

pub(crate) fn info(path: &OsStr) -> Result<Value, &'static str> {
    let (total, available) = measure_disk(Path::new(path))?;
    let (reserve, below_reserve) = disk_policy(total, available);
    Ok(json!({
        "logicalCpuCount": std::thread::available_parallelism().ok().map(usize::from),
        "diskTotalBytes": total,
        "diskAvailableBytes": available,
        "suggestedReserveBytes": reserve,
        "belowSuggestedReserve": below_reserve
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disk_budget_blocks_admission_before_the_reserve_is_used() {
        let gib = 1024 * 1024 * 1024;
        assert!(fits_budget(40 * gib, 10 * gib, 4 * gib));
        assert!(!fits_budget(40 * gib, 10 * gib, 4 * gib + 1));
        assert!(!fits_budget(40 * gib, 5 * gib, 0));
        assert!(!fits_budget(40 * gib, 40 * gib, u64::MAX));
    }

    #[test]
    fn reserve_is_measured_and_does_not_assume_a_fixed_e2b_disk_size() {
        let gib = 1024 * 1024 * 1024;
        assert_eq!(disk_policy(40 * gib, 5 * gib), (6 * gib, true));
        assert_eq!(disk_policy(40 * gib, 7 * gib), (6 * gib, false));
        assert_eq!(disk_policy(10 * gib, 2 * gib), (2 * gib, false));
        assert_eq!(disk_policy(gib, gib), (gib, false));
    }
}
