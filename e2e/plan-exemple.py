"""Plan d'architecte d'exemple (PDF) pour la démo 3D : la scène « plan importé » (e2e/demo3d.mjs).

Extension de la « Supérette Le Bon Prix » (boutique d'exemple, fictive) : 12 x 8 m, surface de vente, réserve, bureau,
WC, entrée vitrée, fenêtres, cotes. Échelle 1/50 sur une page de 280 x 200 mm, soit 14 x 10 m : la page a exactement
les dimensions du niveau « Extension » créé pour le tournage, et le mur du haut (12,00 m) sert à recaler le dessin.
Police : Liberation Sans (SIL OFL), livrée avec pdf.js, intégrée au PDF.

    python e2e/plan-exemple.py   # écrit e2e/plan-exemple.pdf (PyMuPDF)
"""
import math
import os

import pymupdf

ICI = os.path.dirname(os.path.abspath(__file__))
POLICES = os.path.join(ICI, "..", "node_modules", "pdfjs-dist", "standard_fonts")
M = 20 * 72 / 25.4          # 1 m = 20 mm à l'échelle 1/50, en points
L, H = 14, 10               # page en mètres
MUR = (0.12, 0.14, 0.17)
TRAIT = (0.1, 0.1, 0.1)


def p(x, y):
    return pymupdf.Point(x * M, y * M)


def rect(x0, y0, x1, y1):
    return pymupdf.Rect(x0 * M, y0 * M, x1 * M, y1 * M)


doc = pymupdf.open()
page = doc.new_page(width=L * M, height=H * M)
page.insert_font(fontname="lib", fontfile=os.path.join(POLICES, "LiberationSans-Regular.ttf"))
page.insert_font(fontname="libb", fontfile=os.path.join(POLICES, "LiberationSans-Bold.ttf"))
d = page.new_shape()


def plein(x0, y0, x1, y1, couleur=MUR):
    d.draw_rect(rect(x0, y0, x1, y1))
    d.finish(fill=couleur, color=None, width=0)


def ligne(a, b, w=0.6, couleur=TRAIT, tirets=None):
    d.draw_line(p(*a), p(*b))
    d.finish(color=couleur, width=w, dashes=tirets)


def arc(cx, cy, r, a0, a1, w=0.45):
    """Arc de cercle (degrés, sens horaire à l'écran) : ouverture d'une porte."""
    pts = [p(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / 24)), cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / 24)))
           for i in range(25)]
    d.draw_polyline(pts)
    d.finish(color=TRAIT, width=w, dashes="[3 2] 0", closePath=False)


def texte(x, y, s, taille=10, gras=False, centre=True, rot=0, couleur=TRAIT):
    police = "libb" if gras else "lib"
    largeur = pymupdf.get_text_length(s, fontname="helv", fontsize=taille) * 0.98
    if rot == 90:
        page.insert_text(p(x, y) + (taille * 0.35, largeur / 2 if centre else 0), s, fontname=police, fontsize=taille, rotate=90, color=couleur)
    else:
        page.insert_text(p(x, y) - ((largeur / 2) if centre else 0, -taille * 0.35), s, fontname=police, fontsize=taille, color=couleur)


# ───────────── Murs ─────────────
X0, Y0, X1, Y1, E = 1, 1, 13, 9, 0.2          # murs extérieurs (20 cm)
plein(X0, Y0, X1, Y0 + E)
plein(X0, Y1 - E, X1, Y1)
plein(X0, Y0, X0 + E, Y1)
plein(X1 - E, Y0, X1, Y1)
YC = 3.5                                       # cloisons (10 cm) : réserve, bureau, WC au fond
plein(X0 + E, YC - 0.05, X1 - E, YC + 0.05)
plein(6.45, Y0 + E, 6.55, YC)
plein(9.95, Y0 + E, 10.05, YC)
d.commit()
d = page.new_shape()

# ───────────── Ouvertures ─────────────
BLANC = (1, 1, 1)


def fenetre_h(x0, x1, y0, y1):
    plein(x0, y0, x1, y1, BLANC)
    for y in (y0, (y0 + y1) / 2, y1):
        ligne((x0, y), (x1, y), 0.5)
    ligne((x0, y0), (x0, y1), 0.5)
    ligne((x1, y0), (x1, y1), 0.5)


def fenetre_v(y0, y1, x0, x1):
    plein(x0, y0, x1, y1, BLANC)
    for x in (x0, (x0 + x1) / 2, x1):
        ligne((x, y0), (x, y1), 0.5)
    ligne((x0, y0), (x1, y0), 0.5)
    ligne((x0, y1), (x1, y1), 0.5)


fenetre_h(2.0, 4.6, Y1 - E, Y1)
fenetre_h(9.4, 12.0, Y1 - E, Y1)
fenetre_h(7.4, 9.1, Y0, Y0 + E)
fenetre_v(4.8, 7.6, X1 - E, X1)
fenetre_v(4.8, 7.6, X0, X0 + E)

# Entrée : double porte vitrée de 2 m, ouvrant vers l'intérieur.
plein(6.0, Y1 - E, 8.0, Y1, BLANC)
ligne((6.0, Y1 - E), (6.0, Y1 - E - 1.0), 0.9)
ligne((8.0, Y1 - E), (8.0, Y1 - E - 1.0), 0.9)
arc(6.0, Y1 - E, 1.0, 0, -90)
arc(8.0, Y1 - E, 1.0, 180, 270)
ligne((6.0, Y1), (8.0, Y1), 0.5)

# Portes intérieures (90, 90 et 80 cm), ouvrant vers les pièces du fond.
for x, largeur in ((5.4, 0.9), (9.0, 0.9), (10.3, 0.8)):
    plein(x, YC - 0.06, x + largeur, YC + 0.06, BLANC)
    ligne((x, YC - 0.05), (x, YC - 0.05 - largeur), 0.8)
    arc(x, YC - 0.05, largeur, 0, -90)
d.commit()
d = page.new_shape()

# ───────────── Cotes ─────────────
GRIS = (0.25, 0.25, 0.25)


def cote_h(x0, x1, y, s):
    ligne((x0, y), (x1, y), 0.5, GRIS)
    for x in (x0, x1):
        ligne((x, y - 0.15), (x, Y0 - 0.06), 0.4, GRIS)
        ligne((x - 0.1, y + 0.1), (x + 0.1, y - 0.1), 0.9, GRIS)
    texte((x0 + x1) / 2, y - 0.2, s, 11, couleur=GRIS)


def cote_v(y0, y1, x, s):
    ligne((x, y0), (x, y1), 0.5, GRIS)
    for y in (y0, y1):
        ligne((x - 0.15, y), (X0 - 0.06, y), 0.4, GRIS)
        ligne((x - 0.1, y + 0.1), (x + 0.1, y - 0.1), 0.9, GRIS)
    texte(x - 0.2, (y0 + y1) / 2, s, 11, rot=90, couleur=GRIS)


cote_h(X0, X1, 0.55, "12,00")
cote_v(Y0, Y1, 0.55, "8,00")
d.commit()

# ───────────── Pièces, entrée, cartouche ─────────────
texte(7.0, 5.9, "SURFACE DE VENTE", 16, gras=True)
texte(7.0, 6.45, "61 m²", 12)
texte(3.85, 1.95, "RÉSERVE", 11, gras=True)
texte(3.85, 2.4, "12 m²", 10)
texte(8.25, 1.95, "BUREAU", 11, gras=True)
texte(8.25, 2.4, "8 m²", 10)
texte(11.45, 1.95, "WC", 11, gras=True)
texte(11.45, 2.4, "6 m²", 10)
texte(7.0, 9.55, "ENTRÉE", 10, gras=True)
d = page.new_shape()
d.draw_polyline([p(6.85, 9.32), p(7.0, 9.17), p(7.15, 9.32)])
d.finish(color=TRAIT, width=1.0, closePath=False)
d.commit()
texte(X0, 9.55, "SUPÉRETTE LE BON PRIX — EXTENSION", 9, gras=True, centre=False)
fin = "Plan · éch. 1/50 · cotes en mètres"
texte(X1 - pymupdf.get_text_length(fin, fontname="helv", fontsize=9) / M, 9.55, fin, 9, centre=False)

doc.set_metadata({"title": "Supérette Le Bon Prix — Extension (plan d'exemple)", "author": "GestiMarket (démo)", "creator": "e2e/plan-exemple.py",
                  "producer": "PyMuPDF", "subject": "Plan d'exemple pour la démo GestiMarket", "keywords": "", "creationDate": "", "modDate": ""})
doc.subset_fonts()
doc.save(os.path.join(ICI, "plan-exemple.pdf"), garbage=4, deflate=True, clean=True)
print("plan-exemple.pdf écrit")
