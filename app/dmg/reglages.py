# Fenêtre d'installation, lue par dmgbuild :
#   dmgbuild -s app/dmg/reglages.py -D app=CreaNote.app CreaNote CreaNote.dmg
# dmgbuild écrit la mise en page sans ouvrir le Finder, donc aussi sur les machines de GitHub.
import os.path

app = defines["app"]  # noqa: F821 (fourni par dmgbuild)
ici = defines.get("ici", "app/dmg")  # noqa: F821

format = "UDZO"
files = [(app, "CreaNote.app")]
symlinks = {"Applications": "/Applications"}
# Pas de hide_extensions : il marque l'app et casse le contrôle strict de sa signature.
icon = os.path.join(ici, "../icons/icon.icns")
background = os.path.join(ici, "fond.png")  # fond@2x.png est pris avec, pour les écrans Retina

window_rect = ((240, 180), (660, 462))  # 430 de contenu, plus la barre de titre
default_view = "icon-view"
show_status_bar = show_tab_view = show_toolbar = show_pathbar = show_sidebar = False
arrange_by = None
icon_size = 112
text_size = 13
icon_locations = {"CreaNote.app": (185, 206), "Applications": (475, 206)}
