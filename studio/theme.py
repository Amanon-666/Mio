"""Private artwork for this Mac, kept outside the program so an update keeps it.

~/.local/state/dual-next/theme/
  arts/       files laid over the bundled arts (same name replaces)
  studio.css  rules for the workbench
  ui.css      rules for the account and relay pages

Rules are added after the bundled ones instead of replacing whole files, so
the program's own style sheets keep receiving updates.
"""
from pathlib import Path
import shutil

THEME = Path('~/.local/state/dual-next/theme').expanduser()


def apply_theme(sheet, arts, rules, theme=THEME):
    """Lay the private theme over an assembled page. `sheet` loads last there."""
    source = theme / 'arts'
    if source.is_dir():
        shutil.copytree(source, arts, dirs_exist_ok=True, ignore=shutil.ignore_patterns('.*'))
    css = theme / rules
    if css.is_file():
        with sheet.open('a', encoding='utf-8') as out:
            out.write('\n/* Private theme of this Mac. */\n' + css.read_text(encoding='utf-8'))
