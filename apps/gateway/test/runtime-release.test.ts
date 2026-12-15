import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRelease, reconcileRuntime, updateIdle } from "../src/runtime-release.js";

test("unknown activity, queued work, open terminals and active jobs defer installs", () => {
  const idle = { runtimeUpdates: 1, turn: {busy:false}, backgroundTasks:[] };
  assert.ok(updateIdle(idle));
  for (const state of [null, {}, {...idle, runtimeUpdates:0}, {...idle, turn:{busy:true}},
    {...idle, queuedBotChats:["job"]}, {...idle, backgroundTasks:[{status:"running"}]}])
    assert.equal(updateIdle(state), false);
});

test("signed release through the real installer and tool path", async t => {
  const home = mkdtempSync(join(tmpdir(), "runtime-"));
  const root = fileURLToPath(new URL("../", import.meta.url));
  const {privateKey, publicKey} = generateKeyPairSync("ed25519");
  const pem = publicKey.export({type:"spki",format:"pem"}).toString();
  const env = process.env;
  t.after(() => { process.env = env; rmSync(home,{recursive:true,force:true}); });
  writeFileSync(join(home,"key"),privateKey.export({type:"pkcs8",format:"pem"}),{mode:0o600});
  const release = join(home,".vectrabot");
  execFileSync("mkdir",["-p",join(release,"bin")]);
  for (const path of ["health","bin/hello"])
    writeFileSync(join(release,path),"#!/bin/sh\necho ready\n",{mode:0o700});
  const data = execFileSync("bash",[join(root,"publish-runtime.sh"),release],{
    env:{PATH:env.PATH,VECTRA_RUNTIME_VERSION:"1",VECTRA_RUNTIME_SIGNING_KEY_FILE:join(home,"key")},encoding:"utf8"
  });
  for (const change of [{version:2},{archive:"YWJj"},{signature:"AAAA"}])
    assert.throws(()=>parseRelease(JSON.stringify({...JSON.parse(data),...change}),pem));
  process.env = {...env, VECTRA_RUNTIME_FEED:"https://example.invalid/runtime", VECTRA_RUNTIME_TARGETS:"qa", VECTRA_RUNTIME_PUBLIC_KEY:pem};
  t.mock.method(globalThis,"fetch",async()=>new Response(data));
  const target = {
    id:"qa", idle:async()=>true,
    run:async(command:string)=>execFileSync("/bin/sh",["-ec",command],{env:{HOME:home,PATH:"/usr/bin:/bin"},encoding:"utf8"}),
    write:async(path:string,bytes:Buffer)=>writeFileSync(path,bytes,{flag:"wx"}),
  };
  await reconcileRuntime({...target,id:"other"});
  await reconcileRuntime(target);
  assert.equal(readFileSync(join(home,".vectrabot/runtime/version"),"utf8"),"1\n");
  assert.equal(await target.run("~/.vectrabot/runtime/current/bin/hello"),"ready\n");
});
