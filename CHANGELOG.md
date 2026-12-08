# Changelog

## 0.2.0

- Account tokens (`cpat_`): new `accountToken` option (env `CONCIERGE_ACCOUNT_TOKEN`) and `account` resource (`me`, `guilds`, `tokens.list/create/revoke`, raw `request`, `guild(id).request`) for every dashboard route. `guildId` is optional when only an account token is used.

## 0.1.0

- Initial release: typed REST client (`tickets.list` returns `{ tickets, total }`, `tickets.iterate` async iterator) (tickets, agents, customers, tags, kb, transcripts, analytics, csat), typed Tools API client with 208 generated methods, webhook signature verification.
