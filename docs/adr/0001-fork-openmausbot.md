# ADR 0001: Build WorkforceOS as a fork of OpenMausBot
Status: accepted. Reuse its Electron shell, server, CUA integration and Saved Steps semantic replay instead of building
them again. Keep WorkforceOS in new folders (`server/workforce`, `shared/workforce`, `src/workforce`) and limit edits to
upstream files to wiring, so upstream merges stay easy. Do not use `enterprise/` (separate license).
