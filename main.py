"""Sandbox entrypoint: copy PREDICTED.json to /output/PREDICTED.json.

The live bot (bot.mjs) runs on the entrant's own machine; nothing else
written here is scored.
"""

import shutil
from pathlib import Path


def main() -> None:
    src = Path(__file__).resolve().parent / "PREDICTED.json"
    if not src.exists():
        src = Path("/bot/PREDICTED.json")
    out = Path("/output")
    out.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, out / "PREDICTED.json")


if __name__ == "__main__":
    main()
