# Push-review findings overruled by the owner

| Review file | Date | Finding | Why it is a false positive | Decision (owner's words) | Who |
|:--|:--|:--|:--|:--|:--|
| 2026-11-23_2024_e106c06055.deepseek.md | 2026-12-24 | Security: an owner-overruled BLOCK counts as peer-reviewed. Correctness: the self-assessment is dated 2026-11-24, in the future | The change is the model's own rule (framework v0.4.11): the review ran, and an overrule needs the finding, the reason and who decided, on the record. The reviewer objects to the rule, not to an error in the code. The date is UTC: the commit was made at 01:11 UTC on 2026-11-24 | «Counts as reviewed (Recommended)» (VibeQM DEC-180, 2026-11-23) | Eduardo Sanchez |
