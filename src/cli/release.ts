// The entry of the built command line (`bun run build:cli`): main.ts as it is, without its
// shebang naming Bun. A bundle whose entry names Bun is marked as Bun's own (`// @bun`), and Bun
// then reads its text as Latin-1, so every ✓ printed came out garbled. The one file runs on Node
// and Bun alike.

import './main'
