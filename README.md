# wake-word-recorder [(view live)](https://adamjones.me/wake-word-recorder/)

Make an "Okay Nabu" wake word for Home Assistant that's trained on your own voice.

Say 30 short phrases, and the page trains a model on them in your browser. You can compare it with the standard one straight away, then export it for your [Voice Preview Edition](https://www.home-assistant.io/voice-pe/).

![The recorder asking for a phrase](screenshot.png)

**Your recordings stay in your browser.** They aren't uploaded anywhere, and the page can't contact any other server.

## Put it on your Voice Preview Edition

- **With Home Assistant:** add [Wake word library](https://github.com/domdomegg/wake-word-library), select **Upload your own** and give it the zip.
- **With ESPHome:** the zip has instructions.

## How well does it work?

In one home, on everyday "Okay Nabu"s from the person who recorded the 30 phrases, it caught about 95%. The standard model caught 74%.

It also wakes by mistake more often: about once every 4 hours of non-stop speech, against once every 14.

**This is new, and has only been measured with one person's voice.** It hasn't been tested on phones or in Safari yet, or with phrases that aren't in English. If you try it, [tell me how it went](https://github.com/domdomegg/wake-word-recorder/issues).

## How it works

- [`engine/`](engine) runs and trains the model, in WebAssembly. It starts from the official okay_nabu 20241226.3 by Kevin Ahrendt.
- Each recording is copied many times with different speeds, echoes, noise and volume. The rest of what you say teaches it what to ignore.
- [`data/background.bin`](LICENCES.md) has the speech, sound-alikes and noise it learns not to wake up for.

The page is in 20 languages. The translations were made by a machine, so corrections from native speakers are very welcome: they're in [`src/text/`](src/text).

For what helps when training a wake word, see [What I learnt from training 1,256 wake word models](https://adamjones.me/blog/home-assistant-wake-word-training/).

## Contributing

Pull requests are welcomed on GitHub! To get started:

1. Install Git and Node.js
2. Clone the repository
3. Install dependencies with `npm install`
4. Run the app with `npm start`
5. Run `npm run test` to run tests
6. Build with `npm run build`

## Releases

Commits to the master branch are automatically published to GitHub Pages.

## Licence

[AGPL-3.0](LICENSE), except for other people's work, listed in [LICENCES.md](LICENCES.md).
