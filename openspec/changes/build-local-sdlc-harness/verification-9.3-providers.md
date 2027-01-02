# Provider setup in 9.3

## Model and credential selection

The first hosted choices are xAI Grok 4.3 and OpenAI GPT-5.4 mini. Both use Pi 1.7.0's physical Responses models and API-key billing. The supervised subscription profile remains separate. More catalog entries require their own transport evidence.

An offline probe on Node 24.22.3 confirmed both providers request a secret through Pi's API key login. The application test `pi-hosted-model` passed with synthetic credentials. It exercised the missing key, command and environment references, mismatched provider and alternate endpoint. A qualified key resolved even with an unusable model override file. Selection alone enables no CLI dispatch.
