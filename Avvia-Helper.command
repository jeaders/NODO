#!/usr/bin/env bash
# Doppio clic da Finder (macOS): avvia SOLO l'helper di input nativo.
# Usalo su ogni PC che NON è il server: senza helper, chi guarda questo
# schermo da NODO non muove il mouse vero. Non serve il server su questo PC.
cd "$(dirname "$0")" || exit 1
exec bash ./scripts/helper-start.sh
