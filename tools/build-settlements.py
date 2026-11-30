"""Build data/settlements.json from the hu-postal-codes package (MIT, source: Magyar Posta).

Usage: python3 -I tools/build-settlements.py <path/to/postal-codes.json> <out/settlements.json>

Output: [{"name": "Maglód", "slug": "maglod", "zips": ["2234"]}, ...], sorted by name.
Budapest is missing from the source, so it and its 23 districts are added by hand.
"""
import json
import sys
import unicodedata
import re


def slugify(s):
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s


ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII",
         "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX", "XX", "XXI", "XXII", "XXIII"]


def main(src, out):
    rows = json.load(open(src, encoding="utf-8"))
    by_name = {}
    for r in rows:
        name = r["city"].strip()
        by_name.setdefault(name, set()).add(str(r["zip"]))

    by_name.setdefault("Budapest", set())
    for i, rn in enumerate(ROMAN, start=1):
        by_name["Budapest %s. kerület" % rn] = {"1%02d0" % i}

    items = []
    seen = {}
    # Sorted so collision suffixes are stable between runs. Different towns can fold to the
    # same ASCII slug (Komoró / Kömörő); the later one gets its lowest zip appended.
    for name in sorted(by_name):
        slug = slugify(name)
        if slug in seen:
            slug = "%s-%s" % (slug, min(by_name[name]))
            print("collision: %s / %s -> %s" % (seen[slugify(name)], name, slug))
        if slug in seen:
            raise SystemExit("unresolved slug collision: " + slug)
        seen[slug] = name
        items.append({"name": name, "slug": slug, "zips": sorted(by_name[name])})

    items.sort(key=lambda x: x["slug"])
    with open(out, "w", encoding="utf-8") as f:
        json.dump(items, f, ensure_ascii=False, separators=(",", ":"))
    print(len(items), "settlements ->", out)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
