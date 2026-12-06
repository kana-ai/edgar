### Fixed

- Comments EDGAR writes on Linear cards no longer end with a hidden `<!-- edgar:op=… -->` marker. Linear shows that text, so every comment carried a line of noise. EDGAR already creates each comment under an id derived from the write, and now reads a lost answer back by that id alone. Its own comments are still never taken as a person's reply: the Linear feeder skips every comment written by the API key's user, and EDGAR now keeps the id each tracker gives a comment it wrote, so a feed read with another key, such as a second Linear mount, skips that comment too.
