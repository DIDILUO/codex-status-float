# v0.1.1-beta.1

Second public beta release.

## Scope

- Windows-only validation for now.
- Beta quality. Log parsing depends on the current local Codex data format.
- Not an official OpenAI or Codex product.

## Changes

- Added click passthrough for the transparent area around the floating ball.
- The floating ball keeps its original visual window, while clicks outside the circular ball area pass through to windows underneath.

## Windows Assets

- `codex-status-float_0.1.1_x64-setup.exe`: NSIS installer.
- `codex-status-float_0.1.1_x64_en-US.msi`: MSI installer.
- `codex-status-float.exe`: portable executable.

# v0.1.0-beta.1

First public beta release.

## Scope

- Windows-only validation for now.
- Beta quality. Log parsing depends on the current local Codex data format.
- Not an official OpenAI or Codex product.

## Highlights

- Floating desktop status ball for Codex conversation state.
- Watch recent active conversation or selected conversations.
- Multi-conversation status uses the latest valid watched state.
- Configurable Codex data directory with auto-detect, folder picker, manual input and validation.
- Screen edge glow for completion, waiting and error states.
- Per-state synthesized notification sounds with volume control.
- Tray entry, quick menu, settings window and watch-list window.

## Windows Assets

- `codex-status-float_0.1.0_x64-setup.exe`: NSIS installer.
- `codex-status-float_0.1.0_x64_en-US.msi`: MSI installer.
- `codex-status-float.exe`: portable executable.
