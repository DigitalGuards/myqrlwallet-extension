## Unreleased

### Security

- Include the wallet descriptor in post-quantum signing responses so SDK verifiers can bind the public key to the claimed Q-address.

### Fixed

- Pending history entries from the previous test network stay in the list and are no longer polled for a receipt the new network cannot give.
- Offer Speed Up and Cancel only for a pending transaction of the active network, and settle a pending transaction as replaced only by a transaction of its own network with the same nonce.
- Refuse add-network and typed-data signing requests the approval prompt cannot read with an invalid-params error before any prompt opens, and parse the typed-data payload before the seed is decrypted.
- Read the call data of a dApp transaction that names it `input` (as contract calls made with `@theqrl/web3` do), so such a call is shown and signed as the contract call it is; a request whose `data` and `input` differ is refused with an invalid-params error before any prompt opens.
- Sign a dApp transaction that names no type as type 0x2 with the wallet's own fee values, and refuse another transaction type with an invalid-params error before any prompt opens.
- Stop reading an unreachable explorer as an empty collection: a QRC-1155 or non-enumerable QRC-721 collection that only the explorer can list now says so with a Retry, and every explorer request gives up after eight seconds.
- Read name, symbol and standard of an explorer-suggested NFT collection from its contract before it is stored, and keep a contract that is not an NFT out of the wallet.
- Clean and cap text from explorers and contracts, count one token id once however it is spelled, and bound the rows read from one explorer response; explorer history rows need a real transaction hash and keep only QRL addresses as parties. The explorer history warning gets a Retry.
- The Receive screen shows your full address at once, next to the copy button.
- The connection dot is readable in the light theme.
- The wallet stays usable when the explorer is down, slow or wrong: explorer requests give up after eight seconds, and lists that only the explorer can fill say so with a Retry.
- Four hardening fixes ported from the upstream wallet, and two more ported into code that is switched off.

### Changed

- Move to the QRL Foundation's QRL v2.0 RC1 Testnet: chain 32382, shown as "RC1 Testnet", with the same 64-byte (Keccak-512) block and transaction hashes as the previous network. Accounts, keystores, contacts and settings carry over, a stored entry of either earlier test network (chain 3151909 or 3151910) becomes the new one, a site connected on 1.4.7 or 1.4.8 keeps its connection, and pending history entries of both earlier networks stay in the list without being polled for a receipt. The QNS registry and the QuantaSwap escrow keep their addresses on the new network. Tokens and NFT collections imported on an earlier test network belong to that network and have to be added again on the RC1 Testnet.
- Move to the QRL 2.0 test network with 64-byte (Keccak-512) block and transaction hashes: chain 3151910, shown as "Testnet v3". Accounts, keystores, contacts and settings carry over, a stored entry of the previous network becomes the new one (a network a dApp added for chain 3151910 gives way to it), and a site connected on the previous network keeps its connection on the new one.
- Contract calls, token and NFT checks, QNS names and QuantaSwap escrow calls use the Keccak-512 selectors of the new network, and the QuantaSwap escrow on the new network is recognized.
- `@theqrl/web3` 6.0.0, the library set the web wallet uses on the new network.
- Use shorscan.com for explorer links, history, token and NFT discovery and the price fallback; a stored built-in testnet entry follows.
- The light theme uses the web wallet's Ink and blue colours.
- The Welcome screen says in plain words what the wallet does and where keys are kept; the note about the test network is hidden on a build pinned to mainnet.

## [0.3.0](https://github.com/theQRL/qrl-web3-wallet/compare/v0.2.0...v0.3.0) (2026-05-07)

### Features

- close out CIPH-QRLW3-[1-33] ([#22](https://github.com/theQRL/qrl-web3-wallet/issues/22)) ([972695e](https://github.com/theQRL/qrl-web3-wallet/commit/972695e7ab0d6560d1143af4c2221fb5c38e6587))

## [0.2.0](https://github.com/theQRL/qrl-web3-wallet/compare/v0.1.1...v0.2.0) (2026-05-03)

### Features

- updates the zond web3 wallet ([#7](https://github.com/theQRL/qrl-web3-wallet/issues/7)) ([3efa6b1](https://github.com/theQRL/qrl-web3-wallet/commit/3efa6b145cb14b4349ec96c2bb4b1a75e74e4e46))

### Bug Fixes

- add validation for missing fields in ZND transfer request ([4910cc5](https://github.com/theQRL/qrl-web3-wallet/commit/4910cc5d1059586e18ed626e65cb53292fbf29be))
- adds dapp close option ([bd7b6ba](https://github.com/theQRL/qrl-web3-wallet/commit/bd7b6bad625501afa0109a00b0cb903b9aca5cbf))
- Ensure 'to' address is included in ZND transfers via extension ([de75cdc](https://github.com/theQRL/qrl-web3-wallet/commit/de75cdcda5368f0f08c4c8fd1d718ad542cf245a))
- reflects balance on network switch ([a0727ca](https://github.com/theQRL/qrl-web3-wallet/commit/a0727cad111b2b204df8c5c422260f668820bb2b))
