# Bloxchain integration feedback

Looker uses the official BasicFactory and SDK to create a governed Account. The provider signs a route approval and a separate broadcaster submits it. The Account may call only the registry entry point approved for it. Looker checks the route digest stored on Sepolia before serving discovery or issuing a Hedera x402 quote.

The examples for minting, guard configuration, and role configuration made it possible to define the integration without implementing those workflows ourselves. An end-to-end SDK example for allowing a custom registry function, including its selector permissions and a rejected submission with a receipt, would make it easier to adapt the token-transfer example.

Live deployment and demo receipts are pending. This feedback reflects implementation against the published SDK documentation.
