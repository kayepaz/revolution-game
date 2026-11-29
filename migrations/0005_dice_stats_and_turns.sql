-- Revolution Game: site-wide dice statistics, and whose turn it is (for the menu).

-- Every die rolled in any game, by dice type and face.
CREATE TABLE dice_faces (
  sides INTEGER NOT NULL,
  face  INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sides, face)
);

-- Every attack roll, by matchup and outcome.
-- att_pattern: attacker dice all 'same', a 'pair', all 'different', or 'single' (1 die).
-- def_pattern: defender dice 'same', 'different', or 'single'.
CREATE TABLE dice_rolls (
  sides       INTEGER NOT NULL,
  att_dice    INTEGER NOT NULL,
  def_dice    INTEGER NOT NULL,
  att_lost    INTEGER NOT NULL,
  def_lost    INTEGER NOT NULL,
  att_pattern TEXT    NOT NULL,
  def_pattern TEXT    NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sides, att_dice, def_dice, att_lost, def_lost, att_pattern, def_pattern)
);

-- Player ids who can act right now (JSON array), kept up to date by each game.
ALTER TABLE games ADD COLUMN waiting_json TEXT;
