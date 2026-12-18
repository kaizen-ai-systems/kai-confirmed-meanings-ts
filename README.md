# Teach Kai your database status codes · Postgres and MySQL

This TypeScript text-to-SQL starter checks a dictionary for `orders.status`, then asks **“How many orders are Paid?”** The example maps `1` to Pending, `2` to Paid and `3` to Refunded. **Preview is the default.** Saving a confirmed meaning requires explicit approval.

## Preview your codes

Use Node.js 22.9+, a [Kaizen](https://www.kaizenaisystems.com) dashboard key and a connected read-only source you own with confirmed meanings enabled. Use your own `orders` table. The hosted Orders Sample uses different labels.

```sh
npm ci
cp .env.example .env
```

Set `KAIZEN_API_KEY` and `KAIZEN_SOURCE_ID` in your private `.env`. Keep `CONFIRM_DECODE=false` and leave `KAIZEN_API_BASE_URL` commented out unless you use a trusted alternative endpoint.

| Database | `KAIZEN_DIALECT` | `KAIZEN_SCHEMA` |
| --- | --- | --- |
| PostgreSQL | `postgres` | `public` or your schema |
| MySQL 8.0.17+ with InnoDB | `mysql` | Your database name |

```sh
npm start
```

Compare the observed codes, preview and warnings with your business rules. Edit `codeToMeaning` and the question in [src/confirmed-meanings.ts](src/confirmed-meanings.ts) as needed, then preview again. Cover every non-null code. A compatible mapping can still have the wrong labels.

## Save only after review

To approve the mapping for one run in Bash or Zsh, use `CONFIRM_DECODE=true npm start`. This reruns the check and can save a new meaning immediately. Either an existing confirmation or a positive active version blocks the write.

Preview queries use existing confirmations. On completion, `confirmedSemantics` lists the meanings used. `driftedSemantics` flags meanings that need review. A 404 can indicate missing access or a disabled feature. After a 409, review the mapping again.

## Test offline

After installation, run `npm run typecheck` and `npm test`. The [E2E suite](tests/e2e.mjs) runs both dialects against a local mock API with a fake key and verifies that each overwrite guard works independently.

[MIT license](LICENSE) · [Kaizen TypeScript SDK 0.25.0](https://www.npmjs.com/package/@kaizen-ai-systems/sdk/v/0.25.0)
