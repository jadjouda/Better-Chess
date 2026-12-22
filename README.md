# Better Chess

A free Chrome extension that reviews your finished games on lichess and chess.com, and tidies up both sites.

## What it does

- **Game Review:** grades every move (Brilliant, Great, Best, Mistake, Blunder and more), with accuracy, an estimated game rating, an eval bar and a best-move arrow.
- **Why it was bad:** explains blunders in a few words and replays the moves that punish them.
- **Focus mode:** hides ads and clutter and gives you a bigger board. Each site has its own switch.
- **Sounds:** use lichess sounds on chess.com, or the other way round.

It never analyses a game that is still being played. Stockfish runs on your own computer.

## Install

1. Download `better-chess.zip` from the [latest release](../../releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder.

It also works in other Chromium browsers such as Brave, Edge and Arc.

## Build it yourself

You need Node.js. Run these in the project folder:

```
npm install
npm run build
```

Then load the `dist` folder as described above.

## Credits and licence

Better Chess is released under the [GNU GPL v3](LICENSE). It includes:

- [Stockfish](https://stockfishchess.org) through [Stockfish.js](https://github.com/nmrugg/stockfish.js) (GPL v3)
- [chess.js](https://github.com/jhlywa/chess.js) (BSD 2-Clause)
- opening names from [lichess chess-openings](https://github.com/lichess-org/chess-openings) (CC0)

Better Chess is not affiliated with or endorsed by chess.com or lichess.
