#!/usr/bin/env python3
"""Vérifie la signature Eden Dev d'un fichier publié (.sig de Tauri = texte minisign en base64).

Usage : python3 scripts/verify-minisign.py <fichier> <fichier.sig> [clé publique base64]
Sans clé : celle de src-tauri/tauri.conf.json (plugins.updater.pubkey), la même que GestiMarket vérifie.
Python seul (hashlib), sans module à installer. Code de sortie 0 si la signature est bonne.
"""
import base64, hashlib, json, os, sys

p = 2**255 - 19
L = 2**252 + 27742317777372353535851937790883648493
d = -121665 * pow(121666, p - 2, p) % p
I = pow(2, (p - 1) // 4, p)


def inv(x):
    return pow(x, p - 2, p)


def xrecover(y, sign):
    xx = (y * y - 1) * inv(d * y * y + 1) % p
    x = pow(xx, (p + 3) // 8, p)
    if (x * x - xx) % p:
        x = x * I % p
    if (x * x - xx) % p:
        raise ValueError("point invalide")
    if x & 1 != sign:
        x = p - x
    return x


def add(P, Q):
    x1, y1 = P
    x2, y2 = Q
    t = d * x1 * x2 * y1 * y2 % p
    return ((x1 * y2 + x2 * y1) * inv(1 + t) % p, (y1 * y2 + x1 * x2) * inv(1 - t) % p)


def mul(P, e):
    Q = (0, 1)
    while e:
        if e & 1:
            Q = add(Q, P)
        P = add(P, P)
        e >>= 1
    return Q


By = 4 * inv(5) % p
B = (xrecover(By, 0), By)


def decode(b):
    v = int.from_bytes(b, "little")
    y = v & ((1 << 255) - 1)
    return (xrecover(y, v >> 255), y)


def ed25519_ok(pk, msg, sig):
    if len(sig) != 64:
        return False
    try:
        R, A = decode(sig[:32]), decode(pk)
    except ValueError:
        return False
    s = int.from_bytes(sig[32:], "little")
    if s >= L:
        return False
    k = int.from_bytes(hashlib.sha512(sig[:32] + pk + msg).digest(), "little") % L
    return mul(B, s) == add(R, mul(A, k))


def verify(data, sig_b64, key_b64):
    lines = base64.b64decode(sig_b64.strip()).decode().splitlines()
    sig = base64.b64decode(lines[1])
    trusted = lines[2].removeprefix("trusted comment: ")
    glob = base64.b64decode(lines[3])
    key = base64.b64decode(key_b64)
    if key[:2] != b"Ed" or sig[2:10] != key[2:10]:
        return False, "clé différente"
    pk = key[10:]
    msg = hashlib.blake2b(data, digest_size=64).digest() if sig[:2] == b"ED" else data
    if not ed25519_ok(pk, msg, sig[10:]):
        return False, "signature du fichier fausse"
    if not ed25519_ok(pk, sig[10:] + trusted.encode(), glob):
        return False, "commentaire de confiance faux"
    return True, trusted


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    key = sys.argv[3] if len(sys.argv) > 3 else None
    if not key:
        conf = json.load(open(os.path.join(os.path.dirname(__file__), "..", "src-tauri", "tauri.conf.json"), encoding="utf-8"))
        key = base64.b64decode(conf["plugins"]["updater"]["pubkey"]).decode().splitlines()[1].strip()
    data = open(sys.argv[1], "rb").read()
    ok, info = verify(data, open(sys.argv[2], encoding="utf-8").read(), key)
    print(("signature Eden Dev bonne : " if ok else "SIGNATURE REFUSÉE : ") + info)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
