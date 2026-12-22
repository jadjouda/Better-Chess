Better Chess for Lichess & Chess.com
====================================

Install / update (Chrome, Brave, Edge, Arc):
1. Open chrome://extensions
2. Turn on "Developer mode" (top right)
3. Click "Load unpacked" and pick this folder (the one with manifest.json in it)
   (If it's already installed, just press the reload arrow on its card.)
4. Pin the extension (puzzle icon) to change settings.

Use:
- lichess: your own games, on the game page as soon as the game ends. lichess's analysis board is left untouched.
- chess.com: chess.com/analysis, or any finished game (chess.com/game/live/...) once the result is shown.
Every main-line move gets a grade: Brilliant, Great, Best, Excellent, Good, Book,
Inaccuracy, Mistake, Miss, Blunder, plus accuracy for both players and the opening name.
Grades appear after a quick pass (well under a second) and are then refined to full depth.
Games you've already opened are graded instantly next time.
On chess.com a green arrow shows the best move whenever the move played wasn't the best.
chess.com's own eval bar is switched on automatically on finished games and the analysis board.
Moves you try yourself (side lines) are graded too, as soon as the engine has looked at them.

It never runs during a live game.
Stockfish 19 (lite) runs locally on several CPU cores; nothing is sent anywhere.
Book moves and opening names come from the lichess chess-openings data set (bundled, offline).
