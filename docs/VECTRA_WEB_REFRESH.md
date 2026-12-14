# Vectra Cloud web refresh

- The public homepage leads with a responsive, keyboard-operable Agent / Terminal / Files demo. It uses example output, not a sandbox or model call. Motion is brief, CSS-only, and disabled for reduced-motion preferences.
- Pricing cards read from the existing billing configuration endpoint; the page no longer displays hard-coded prices or silently invents them when the endpoint is unavailable.
- The authenticated workspace dashboard separates account overview, workspace selection, and workspace detail. It adds loading placeholders, accessible error feedback, and larger phone-friendly controls. Workspace provisioning, lifecycle, billing, and model configuration behavior remain unchanged.
- The authenticated dashboard passes its server-resolved user into the header, removing the extra account lookup on that route.
- The chat-mirror pagination change only narrows existing optional numeric values to resolve a pre-existing production TypeScript build failure.
