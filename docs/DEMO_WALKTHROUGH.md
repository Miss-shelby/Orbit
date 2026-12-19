# Orbit Testnet Demo Walkthrough

This guide takes you from a fresh clone to all three MVP success criteria from [`Docs/MVP_SPEC.md`](../Docs/MVP_SPEC.md#7-success-criteria--demo-checklist), running on Stellar **testnet**:

1. **The Handshake** - a subscriber subscribes through the checkout widget (USDC `approve` + `create_vault`).
2. **The Pull** - the merchant executes a pull from the dashboard or API.
3. **The Split** - a CSV batch payroll is signed once and pays several wallets in one transaction.

> **No wallet or testnet funds handy?** Set `NEXT_PUBLIC_DEMO_MODE=true` (or open the dashboard with `?demo=true`) to explore every dashboard screen with mock data. Demo mode never touches the chain. The rest of this guide is the real testnet path.

---

## 1. Prerequisites

| Tool | Why | Check |
|---|---|---|
| Node.js 22 and npm 10+ | frontend, backend, widget (CI uses Node 22) | `node -v` |
| [Stellar CLI](https://developers.stellar.org/docs/tools/stellar-cli) | create identities, fund, deploy, inspect | `stellar --version` |
| Rust stable + `wasm32v1-none` target | only if you deploy your own contract | `rustup target add wasm32v1-none` |
| [Freighter](https://www.freighter.app/) browser extension | signs every transaction | extension installed |
| A [Supabase](https://supabase.com) project | the Merchant API stores plans and subscriptions | URL + service-role key |

### 1.1 Put Freighter on testnet

Freighter -> network selector (top right) -> **Test Net**. Every flow below fails with a network-mismatch error if Freighter is on Mainnet (see [Troubleshooting](#6-troubleshooting)).

Use **two Freighter accounts** so the roles stay clear:

- **Merchant** account: receives subscription fees and sends payroll.
- **Subscriber** account: subscribes and pays.

You can create both in Freighter (Account menu -> *Add a new account*).

### 1.2 Fund both accounts with friendbot

Each account needs XLM for fees (and the account must exist on-chain):

```bash
# Replace with your own G... addresses
curl "https://friendbot.stellar.org/?addr=<MERCHANT_G_ADDRESS>"
curl "https://friendbot.stellar.org/?addr=<SUBSCRIBER_G_ADDRESS>"
```

Or, with the Stellar CLI:

```bash
stellar keys generate merchant --network testnet --fund
stellar keys address merchant
```

### 1.3 Get testnet USDC (trustline + faucet)

Orbit settles in 7-decimal testnet USDC (a Stellar Asset Contract). For **each** account that will hold USDC (subscriber and merchant):

1. In Freighter, **Manage assets -> Add asset** and add `USDC` with the Circle **testnet** issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`. This creates the trustline.
2. Request testnet USDC from the [Circle faucet](https://faucet.circle.com/) (choose *Stellar Testnet*) for the **subscriber** address. 20-50 USDC is plenty. For the payroll demo, also fund the **merchant**.

Find the USDC contract (SAC) ID you will need in the next step:

```bash
stellar contract id asset \
  --asset USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 \
  --network testnet
```

Save the printed `C...` value as `USDC_CONTRACT_ID`.

---

## 2. Contract, backend, frontend and widget

```bash
git clone https://github.com/Orbit-xyz/Orbit.git
cd Orbit
```

### 2.1 Point at (or deploy) the Orbit contract

**Option A - use the shared testnet deployment (fastest).** The contract ID in [`apps/backend/.env.example`](../apps/backend/.env.example) (`ORBIT_CONTRACT_ID`) is the public testnet deployment. Use it as `ORBIT_CONTRACT_ID` below.

**Option B - deploy your own.**

```bash
stellar keys generate alice --network testnet --fund   # deployer identity used by the script
bash scripts/deploy.sh                                  # builds, deploys, syncs IDs into the app env files
```

`scripts/deploy.sh` documents its overrides (`DEPLOYER_IDENTITY`, `DRY_RUN=1`, ...) in its header. Re-running it upgrades the existing contract instead of redeploying.

### 2.2 Backend (Merchant API, port 3001)

```bash
cp apps/backend/.env.example apps/backend/.env
```

Edit `apps/backend/.env`:

```dotenv
SUPABASE_URL=https://<your-project>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>          # server-side only, never commit
ORBIT_CONTRACT_ID=<contract id from 2.1>
SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
```

Apply the database schema (`apps/backend/schema.sql` plus `apps/backend/migrations/`) to your Supabase project, then start the API from the repo root:

```bash
npm --prefix apps/backend install
npm run dev:backend        # http://localhost:3001
```

### 2.3 Frontend (Merchant dashboard + hosted checkout, port 3000)

```bash
cp apps/frontend/.env.example apps/frontend/.env.local
```

Edit `apps/frontend/.env.local`:

```dotenv
NEXT_PUBLIC_ORBIT_API_URL=http://localhost:3001
NEXT_PUBLIC_DEMO_MODE=false
NEXT_PUBLIC_ORBIT_CONTRACT_ID=<contract id from 2.1>
NEXT_PUBLIC_USDC_CONTRACT_ID=<USDC_CONTRACT_ID from 1.3>
NEXT_PUBLIC_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
```

```bash
npm --prefix apps/frontend install
npm run dev                # http://localhost:3000
```

### 2.4 Checkout widget (embeddable, port 5173)

The hosted checkout at `/pay/<planId>` already runs inside the frontend. To demo the **embeddable widget** that merchants put on their own site:

```bash
cd packages/checkout-widget
npm install
```

Create `packages/checkout-widget/.env`:

```dotenv
VITE_ORBIT_CONTRACT_ID=<contract id from 2.1>
VITE_USDC_CONTRACT_ID=<USDC_CONTRACT_ID from 1.3>
VITE_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
VITE_STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
```

```bash
npm run dev                # http://localhost:5173
```

See [`packages/checkout-widget/README.md`](../packages/checkout-widget/README.md) for props and build output.

---

## 3. Flow 1 - The Handshake (subscribe)

**Goal:** a subscriber approves a USDC allowance and creates a vault on-chain.

1. Open `http://localhost:3000/signup`, connect the **Merchant** Freighter account and finish onboarding.
2. In the dashboard, open **Subscription Plans** and create a plan (for example *Pro Plan*, `5` USDC, every `30` days). Copy the plan ID or the checkout link shown for it.
3. Switch Freighter to the **Subscriber** account.
4. Open the checkout (`http://localhost:3000/pay/<planId>`, or the widget at `http://localhost:5173` configured with that `planId`).
5. Click **Connect wallet**, choose **Freighter**, and approve the connection.
6. Click subscribe. Freighter asks you to sign **two** transactions in order: the USDC `approve` (allowance), then `create_vault`. Sign both.
7. Wait for the confirmation screen. The widget only records the subscription with the API after both transactions confirm.

**Expected result**

- The checkout shows a success receipt with a transaction hash.
- **Dashboard -> Subscribers** lists the subscriber wallet with status **Active** for your plan.
- The subscriber's USDC balance is unchanged (no funds move at handshake; only an allowance is set).

**Verify on-chain**

- Open the receipt's transaction hash at `https://stellar.expert/explorer/testnet/tx/<HASH>`: you should see an `approve` invocation on the USDC contract and `create_vault` on the Orbit contract, plus a `vault_created` event.
- Or read the vault with the CLI:

  ```bash
  stellar contract invoke --id $ORBIT_CONTRACT_ID --source subscriber --network testnet -- \
    get_vault --user <SUBSCRIBER_G_ADDRESS> --merchant <MERCHANT_G_ADDRESS>
  ```

  (The function list is in the root README's *Contract Functions* table. Use `stellar contract invoke ... -- --help` to see everything your deployed version exposes.)

---

## 4. Flow 2 - The Pull (Execute Pull)

**Goal:** the merchant pulls the subscription fee straight from the subscriber's wallet.

**From the dashboard**

1. Switch Freighter back to the **Merchant** account and open **Dashboard -> Subscribers**.
2. Open the subscriber (customer drawer) and click **Execute Pull Now**, or tick several rows and use **Execute Pull for Selected**.
3. Sign the transaction in Freighter.

**Or via the API** (the merchant API key is created from the dashboard's API settings, or with `npm --prefix apps/backend run create-api-key`):

```bash
curl -X POST http://localhost:3001/trigger-pull \
  -H "Authorization: Bearer <MERCHANT_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"subscription_id":"<SUBSCRIPTION_ID>"}'
```

The response contains an unsigned transaction envelope for the merchant to sign and submit. See [`apps/backend/README.md`](../apps/backend/README.md) for request signing requirements and the exact payload.

**Expected result**

- The subscriber's USDC balance drops by the plan amount; the merchant's rises by the same amount.
- The subscriber row shows an updated last-payment / next-billing date in **Dashboard -> Subscribers**.
- A second pull right away fails with `Too early to pull funds` (the interval is enforced by the contract). That is correct behaviour.

**Verify on-chain**

- `https://stellar.expert/explorer/testnet/tx/<HASH>` shows a `transfer_from` on the USDC contract and a `funds_pulled` event.
- Check both balances on `https://stellar.expert/explorer/testnet/account/<G_ADDRESS>`.

Example of the dashboard's resolution screen for a pull that did not succeed (see *Troubleshooting* for causes):

![Past-due payment resolution](../apps/frontend/screenshots/issues-105-past-due-resolution.png)

---

## 5. Flow 3 - The Split (CSV batch payroll)

**Goal:** pay several wallets in one transaction, signed once.

1. As the **Merchant**, make sure the merchant account holds enough testnet USDC (see 1.3) and has approved the Orbit contract on USDC (the dashboard prompts for the allowance on first run).
2. Open **Dashboard -> Batch Payroll**.
3. Create a CSV with this header and one row per recipient (use real testnet `G...` addresses that have a USDC trustline):

   ```csv
   Name,Role,StellarWallet,AmountUSDC
   Alice,Engineer,G...ALICE,10
   Bob,Designer,G...BOB,5.5
   Carol,Contractor,G...CAROL,2
   ```

4. Drop the file on the upload area. Review the table: invalid or duplicate wallets are flagged and **Run Batch Payroll** stays disabled until they are fixed (use **Merge duplicate amounts** for duplicates). Optional: **Simulate Payroll Run** performs a dry run first.
5. Click **Run Batch Payroll**, review the total and sign **once** in Freighter.

![Payroll review](../apps/frontend/screenshots/issues-104-payroll-review.png)

**Expected result**

- All recipients flip to **DISBURSED** together. If any one transfer fails, the whole batch reverts and nothing is paid.
- Each recipient's USDC balance increases by its amount.

**Verify on-chain**

- One transaction at `https://stellar.expert/explorer/testnet/tx/<HASH>` containing a `batch_disburse` invocation, one `transfer_from` per recipient and a single `batch_disbursed` event.

---

## 6. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "Wrong network" / Freighter refuses to sign / passphrase mismatch | Freighter is on Mainnet or Futurenet, or the app env has a different passphrase | Switch Freighter to **Test Net**; confirm `*_STELLAR_NETWORK_PASSPHRASE` is `Test SDF Network ; September 2015` |
| "Account not found" / simulation fails for a brand-new address | The account was never funded | Fund it with friendbot (1.2) |
| `trustline` / "missing trustline" error, or recipient transfer fails in payroll | The account has no USDC trustline | Freighter -> Manage assets -> add `USDC` with the Circle testnet issuer (1.3). Every payroll recipient needs one too |
| "Insufficient balance" at checkout or pull | Not enough testnet USDC | Request more from the Circle faucet |
| `insufficient allowance` on pull or payroll | The `approve` expired (`live_until_ledger`), was fully spent, or was revoked | Subscriber: subscribe again (re-approve). Merchant payroll: re-approve in the dashboard prompt |
| `Too early to pull funds` | Billing interval has not elapsed since the last pull | Wait for the next cycle, or create a plan with a short interval for demos |
| `Vault does not exist` | The subscriber cancelled, or the handshake never completed | Re-run Flow 1 |
| Checkout loads but the subscription never appears in the dashboard | The API call that records it failed after the chain step | Check the backend logs and `NEXT_PUBLIC_ORBIT_API_URL`; the reconciliation worker (`npm --prefix apps/backend run reconcile`) backfills from chain events |
| Dashboard shows mock data | `NEXT_PUBLIC_DEMO_MODE=true` or `?demo=true`, or not signed in | Set `NEXT_PUBLIC_DEMO_MODE=false`, remove `?demo=true`, sign in |
| Wallet popup never appears | Freighter locked, or the site is not allowed | Unlock Freighter and allow `localhost` |

Still stuck? Run the automated suites to rule out a broken checkout:

```bash
npm --prefix apps/frontend test
cd packages/checkout-widget && npm test
```
