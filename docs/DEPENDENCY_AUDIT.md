# Production dependency audit

Run from each package: `npm audit --omit=dev`.

| Package | Critical | High | Notes |
| --- | --- | --- | --- |
| `apps/frontend` | 0 | 0 | `next` 15.5.31; `next`'s pinned `postcss` overridden to `^8.5.35` (same major). |
| `apps/backend` | 0 | 0 | `express` 5.3.0 with `body-parser` 2.4.0, `follow-redirects` 1.16.3. |
| `packages/checkout-widget` | 0 | 8 | One upstream chain, explained below. |

## Known remaining findings

### `zod` 3.22.4 under `@reown/appkit-*` (checkout widget, 8 high)

`@creit.tech/stellar-wallets-kit` 2.8.0 (latest 2.x) pins `@reown/appkit` 1.8.21, and
`@reown/appkit-wallet` pins `zod` 3.22.4 exactly
([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), memory exhaustion
when validating oversized constrained collections). The fix is only in `zod` 4.6.6+, a major
change for appkit, so it is not overridden. The seven `@reown/appkit*` entries are the same
finding reported once per package.

`npm audit fix --force` "fixes" it by downgrading the kit to 1.9.2, which drops the 2.x wallet
modules the widget uses: do not run it. Revisit when the kit ships an appkit release on zod 4.

Exposure: appkit validates WalletConnect data inside the shopper's browser, not on Orbit servers.

## Overrides in use

- `apps/frontend`: `"next": { "postcss": "^8.5.35" }`. Next 15 pins `postcss` 8.4.31; the fix
  is a minor release of the same major, and `next build` passes with it.
- `packages/checkout-widget`: `"@coinbase/cdp-sdk": "^1.65.0"`. In range for its parent
  (`@base-org/account` asks for `^1.56.0`); 1.65 moves to `zod` 4 and `abitype` 1.3.
