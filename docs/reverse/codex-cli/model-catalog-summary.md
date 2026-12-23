| slug | display name | context | default effort | efforts | multi-agent | visibility | base prompt chars |
| --- | --- | ---: | --- | --- | --- | --- | ---: |
| gpt-6.3-astra | GPT-6.3-Astra | 272000 | low | low, medium, high, xhigh, max, ultra, persistent | v2 | list | 18141 |
| gpt-6.2-sol | GPT-6.2-Sol | 500000 | low | low, medium, high, xhigh, max, ultra | v2 | list | 25933 |
| gpt-6.2-astra | GPT-6.2-Astra | 272000 | low | low, medium, high, xhigh, max, ultra | v2 | list | 25933 |
| gpt-6-astra | GPT-6-Astra | 272000 | low | low, medium, high, xhigh, max, ultra | v2 | list | 21175 |
| gpt-6.1-sol | GPT-6.1-Sol | 500000 | low | low, medium, high, xhigh, max, ultra | v2 | list | 21524 |
| gpt-6.1-terra | GPT-6.1 Terra | 500000 | low | low, medium, high, xhigh, max, ultra | v2 | list | 21175 |
| gpt-6-sol | GPT-6-Sol | 272000 | medium | low, medium, high, xhigh, max, ultra | v2 | list | 18748 |
| gpt-6-luna | GPT-6-Luna | 272000 | medium | low, medium, high, xhigh, max | v2 | list | 17793 |
| gpt-5.6-sol | GPT-5.6-Sol | 272000 | low | low, medium, high, xhigh, max, ultra | v2 | list | 17730 |
| gpt-5.6-terra | GPT-5.6-Terra | 272000 | medium | low, medium, high, xhigh, max, ultra | v2 | list | 17730 |
| gpt-5.6-luna | GPT-5.6-Luna | 272000 | medium | low, medium, high, xhigh, max | v1 | list | 17730 |
| gpt-daybreak-blue-latest | Daybreak Blue | 272000 | low | low, medium, high, xhigh, max, ultra | v2 | hide | 17730 |
| gpt-daybreak-red-latest | Daybreak Red | 372000 | medium | low, medium, high, xhigh, max, ultra | v2 | hide | 17729 |
| gpt-5.5 | GPT-5.5 | 272000 | medium | low, medium, high, xhigh |  | list | 21459 |
| codex-auto-review | Codex Auto Review | 272000 | medium | low, medium, high, xhigh, max | v1 | hide | 17730 |

Policy components per model (`model_messages`) are in `models.bundled.json`.
They include `instructions_template`, `persistent_instructions`, `collaboration_modes`,
`auto_review`, `guardian_v2`, `token_budget`, and `confirmation_policies` where present.
