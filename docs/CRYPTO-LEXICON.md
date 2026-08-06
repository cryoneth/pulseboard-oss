# Pulseboard crypto lexicon

Pulseboard content analysis v4 uses these local, deterministic rules. No
message text is retained in ordinary analytics, and no external API or LLM is
used. Terms use word boundaries and normalized capitalization/apostrophes.

These matches are review signals, not proof that a member is deceptive or that
a claim is false.

## Positive crypto sentiment

Single terms:

`adoption`, `audited`, `breakout`, `buidl`, `building`, `bullish`, `legit`,
`mooning`, `partnership`, `recovered`, `secure`, `transparent`, `undervalued`,
`utility`

Phrases:

`all time high`, `bull run`, `buy the dip`, `diamond hands`, `great utility`,
`legit project`, `mass adoption`, `organic growth`, `strong community`,
`strong project`, `to the moon`

## Negative crypto sentiment

Single terms:

`abandoned`, `bankrupt`, `bankruptcy`, `bearish`, `collapse`, `collapsed`,
`collapsing`, `compromised`, `crash`, `crashed`, `crashing`, `dead`, `drained`,
`draining`, `dumping`, `exploit`, `exploited`, `fake`, `fraud`, `fraudulent`,
`hacked`, `honeypot`, `insolvent`, `insolvency`, `manipulated`, `manipulation`,
`ponzi`, `rekt`, `rug`, `rugged`, `rugging`, `rugpull`, `scam`, `scammer`,
`scammers`, `scamming`, `stolen`, `vaporware`, `worthless`

Phrases:

`cant withdraw`, `cannot withdraw`, `do not like`, `dont like`, `fuck this`,
`funds are locked`, `funds are missing`, `going to zero`, `is shit`,
`leave this project`, `leave this projecr`, `liquidity is gone`,
`no liquidity`, `team cannot be trusted`, `this shit`,
`withdrawals are frozen`

## Contextual FUD-like review phrases

Scam, rug, and abandonment:

`abandoned project`, `dead project`, `devs disappeared`, `devs rugged`,
`exit scam`, `fake project`, `get out now`, `get out of this project`,
`get your money out`, `leave this project`, `leave this projecr`,
`project is a scam`, `project is dead`, `project is finished`,
`project is worthless`, `rug incoming`, `rug pull`, `rug soon`, `rugpull`,
`rugged everyone`, `sell everything`, `sell now`, `slow rug`, `soft rug`,
`team are scammers`, `team cannot be trusted`, `team disappeared`,
`team dumping`, `team is a scam`, `team is dumping`, `team is scam`,
`team is scammers`, `team rugged`,
`team will rug`, `they are lying`, `they are scammers`, `they should rug`,
`they stole our money`, `they will rug`, `theyre scam`, `theyre scammers`,
`this is a scam`,
`token is worthless`, `vaporware`

Liquidity, insolvency, and withdrawals:

`bank run`, `bankruptcy is coming`, `cant withdraw`, `cannot withdraw`,
`collapse is coming`, `everyone is losing money`, `funds are gone`,
`funds are locked`, `funds are missing`, `funds were stolen`,
`going bankrupt`, `going insolvent`, `going to zero`, `liquidity drained`,
`liquidity is gone`, `liquidity pulled`, `liquidity removed`, `no liquidity`,
`platform is dead`, `platform is dying`, `withdraw everything`, `withdraw now`,
`withdrawals are frozen`, `withdrawals are paused`

Security and manipulation:

`contract was exploited`, `devs are dumping`, `insider dumping`,
`protocol was hacked`, `pump and dump`, `team removed liquidity`,
`this will crash`, `wallet was hacked`

Bare `FUD`, `bearish`, `dump`, and `withdraw` do not create a FUD review signal.
Negated and educational uses such as `not a scam`, `what is a rug pull`, and
`how to avoid a rug pull` are excluded.

## Scam-solicitation review phrases

This signal describes suspicious requests or promises, not members criticizing
a project:

`double your`, `guaranteed profit`, `guaranteed returns`,
`pay activation fee`, `private key`, `recovery phrase`, `seed phrase`,
`send crypto`, `send funds`, `send me crypto`, `send tokens`,
`validate your wallet`, `verify your wallet`, `wallet validation`,
`wallet verification`

## Promotional-spam review phrases

`airdrop link`, `claim airdrop`, `claim now`, `claim your airdrop`,
`click here`, `dm me`, `free money`,
`join my telegram`, `limited offer`, `message me`, `presale live`,
`promo code`, `whitelist spot`

Repeated words and messages containing three or more different links are also
spam signals.

## Profanity review terms

`asshole`, `bastard`, `bitch`, `bullshit`, `crap`, `cunt`, `dickhead`,
`dumbass`, `fuck`, `fucked`, `fucker`, `fucking`, `idiot`, `moron`,
`motherfucker`, `prick`, `retard`, `retarded`, `shit`, `shitty`, `wtf`

Server-specific additions can be appended with `CONTENT_PROFANITY_TERMS`,
`CONTENT_FUD_TERMS`, `CONTENT_SPAM_TERMS`, and `CONTENT_SCAM_TERMS`.

## Terminology references

- [CoinMarketCap: FUD](https://coinmarketcap.com/academy/glossary/fud)
- [Coinbase: rug pulls](https://www.coinbase.com/learn/tips-and-tutorials/what-is-a-rug-pull-and-how-to-avoid-it)
- [CoinMarketCap: REKT](https://coinmarketcap.com/academy/glossary/rekt)
- [Coinbase: bull and bear markets](https://www.coinbase.com/learn/crypto-basics/what-is-a-bull-or-bear-market)
