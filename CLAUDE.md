# hmail

## Reading (for future agents)
- One reading path: Panini, `readDocument` in `reader/reading.js`; `readFull` (`reader/reading-full.js`) composes claims, notes and acts on it. Read Panini's `HOW-WE-READ.md` and `CANON.md` before touching reading (where they name Zenodotus `native/`, the reader is now Panini's `reader/`).
- Read whole documents. Never `lexicon: false` (`readFull` defaults to it, so pass `lexicon: "hyperlexicon"`), never a degraded read, never your own tokenizer, parser or word-list reader.
- Check the result's gaps, `aliasReport` and the capacities used (`capacitiesOf`). A gap is a failure to fix, not to hide; a clean gap list is not proof.
- The hyperlexicon is asked over loopback through janus's door, which you start: in a janus checkout, `node native/organs/hyperlexicon/door.mjs --bin <store> --port 11450` (`HL_DOOR` names another address). With none running, a read names `hyperlexicon_unanswered`: start it, do not switch the hyperlexicon off.
- Natural-language mechanics go in Panini. General, experience-based work that runs in EOT (or gets us there) goes in khora, janus or penelope and writes to that instance's shared pharos log.
- A full read is handed, in the environment: `PHAROS_HOME` and `PHAROS_REPO` (a pharos checkout), `PHAROS` (the instance's log; unset, pharos picks its own), `KHORA_JANUS_HOME` (a janus checkout), `KHORA_PRIORS_DIR` (language priors, published as a Zenodotus release), `FOLD_FEATCTX_DIR` (else Panini's `tables/`), `FOLD_SUPPORT_AUX` (`tables/support-aux.json`, for janus's clause cutting), `FOLD_LIBRARY` (optional data library).
