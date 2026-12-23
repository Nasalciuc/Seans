# Fonts

Unbounded (titles, hours), Onest (text) and JetBrains Mono (digits that change), all under the
SIL Open Font License. The files come from the `@fontsource-variable` packages, version 5.3,
cut down to the letters this site uses:

| File                    | Characters                                                        | Size     |
| ----------------------- | ----------------------------------------------------------------- | -------- |
| `*-latin`               | Latin-1 and punctuation, as published                             | 33–51 KB |
| `*-romanian`            | Ă ă Ș ș Ț ț; the full Latin Extended file for Unbounded is 115 KB | 3 KB     |
| `*-cyrillic`            | as published                                                      | 16–31 KB |
| `jetbrains-mono-digits` | 0–9 and `, - . / :`                                               | 6 KB     |

```sh
pyftsubset unbounded-latin-ext-wght-normal.woff2 --unicodes=U+0102-0103,U+0218-021B \
  --flavor=woff2 --layout-features='*' --output-file=unbounded-romanian.woff2
```
