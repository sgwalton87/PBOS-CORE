# Reproduce isolated Playbook QA

Source revision: `b2c2259d67f30ca068f32cd1889542991f294e42`

## Canon references

- [PPS-010](../../docs/PPS/PPS-010_DEPENDENCY_STANDARDS.md)
- [PPS-012](../../docs/PPS/PPS-012_SECURITY_AND_PERMISSIONS.md)

## Reproduce and verify

- Inspect the [pinned workflow](https://github.com/sgwalton87/playbook-platform/blob/b2c2259d67f30ca068f32cd1889542991f294e42/.github/workflows/platform-qa.yml).
- Repository check: `npm run lint`.
- Repository check: `npm run test`.
- Use disposable accounts and services. Record app, database and mail-capture origins before opening the browser.
- Confirm the browser job runs on the proposed commit. Record the browser, workflow attempt, and artifact links.
- Record skipped journeys separately from passing ones. Preserve failed traces and confirm teardown.

## Evidence to retain

- `docs/PPS/manifest.json` SHA-256 `c56071d0e56b6064b0748f2f35a11771dc87dec60b3432c134112d50c28257a0`
- `docs/PPS/PPS-010_DEPENDENCY_STANDARDS.md` SHA-256 `9ffcd6f82762ac8da968e5b4a8f963483635f33c47dc3e6f0f4844a82a7385ee`
- `docs/PPS/PPS-012_SECURITY_AND_PERMISSIONS.md` SHA-256 `6742bb7b9ec6a52067e83bae236ae173a3dad304c3db119fd5d6664f592ecfe7`
- `.github/workflows/platform-qa.yml` SHA-256 `4fc610bda007f9b9f33c119a29595fb18db8d95328a197a7d24a62fb1446766f`
- `package.json` SHA-256 `d5b9c5d07aa389caeb1dcb80e3ba4cf5ec02ee9d11bab4cfaa88c47eaa2e5f27`
