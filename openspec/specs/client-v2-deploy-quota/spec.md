# client-v2-deploy-quota Specification

## Purpose
**Area:** `api/deploy-quota`, the route a Kora deploy asks before it sends (client-v2 API)

Grants a Kora deploy to a signed-in user within their tier's allowance, and issues the stable `user_id` the Kora deployer counts its limits by, so the user's account id never reaches the deployer.

## Requirements

### Requirement: The route serves signed-in users only

`POST /api/deploy-quota` SHALL answer 401 with `{ "error": "signed_out" }` when the request carries no valid session, before reading the body. Any method but `POST` SHALL be answered 405.

#### Scenario: No session

- **WHEN** a request with no session cookie posts a reserve
- **THEN** the route answers 401 with `{ "error": "signed_out" }`

#### Scenario: GET

- **WHEN** a signed-in user sends `GET /api/deploy-quota`
- **THEN** the route answers 405

### Requirement: A reserve returns a grant

A body `{ "action": "reserve", "lamports": n, "upgrade": boolean }`, `n` a positive integer, SHALL be answered 200 with `{ "grant": string, "userId": string, "tier": "newcomer" | "established" }` when the tier's allowance covers `n`. Any other body SHALL be answered 400 with `{ "error": "bad_request" }`.

#### Scenario: Reserve within the allowance

- **WHEN** a signed-in user reserves 1000000 lamports and the tier's allowance is unset
- **THEN** the route answers 200 with a grant, a `userId` and the user's tier

#### Scenario: Negative amount

- **WHEN** a signed-in user reserves -5 lamports
- **THEN** the route answers 400 with `{ "error": "bad_request" }`

### Requirement: The user id is stable and opaque

The `userId` SHALL be an HMAC-SHA256 of the user's account id under a server secret, hex encoded: the same for every grant of one user, different between users, and not reversible to the account id.

#### Scenario: Two grants of one user

- **WHEN** one signed-in user reserves twice
- **THEN** both answers carry the same `userId`, and it does not contain the account id

### Requirement: The tier follows the GitHub account's age

The route SHALL answer `established` for a user whose stored GitHub account creation date is older than the agent route's newcomer age in days, and `newcomer` otherwise, including when no date is stored, the same rule the agent route's tiers use.

#### Scenario: Unknown age

- **WHEN** the server has no account age for the user
- **THEN** the grant's tier is `newcomer`

### Requirement: Each tier has a per-deploy allowance

The allowance of a tier SHALL be the largest rent in lamports one deploy may reserve, read from `KORA_DEPLOY_MAX_LAMPORTS_NEWCOMER` and `KORA_DEPLOY_MAX_LAMPORTS_ESTABLISHED`. An unset value SHALL approve every amount. A reserve above the allowance SHALL be answered 429 with `{ "error": "over_allowance", "tier": tier, "maxLamports": n }`.

#### Scenario: Over a newcomer's allowance

- **WHEN** `KORA_DEPLOY_MAX_LAMPORTS_NEWCOMER` is 2000000000 and a newcomer reserves 3000000000 lamports
- **THEN** the route answers 429 with `{ "error": "over_allowance", "tier": "newcomer", "maxLamports": 2000000000 }`

### Requirement: A settle records what the deploy spent

A body `{ "action": "settle", "grant": string, "lamports": n, "outcome": "succeeded" | "failed" }` SHALL be answered 204 for a grant the route issued to the same user, and 404 with `{ "error": "unknown_grant" }` otherwise. The route SHALL log the settle with the tier, the amount and the outcome, and no account id.

#### Scenario: Settle of another user's grant

- **WHEN** user B settles a grant issued to user A
- **THEN** the route answers 404 with `{ "error": "unknown_grant" }`
