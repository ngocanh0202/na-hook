"""Export installed NIKKE locale text and reconcile campaign scene IDs."""

import argparse
import json
import re
import sqlite3
import zipfile
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from nikke_nkdb import open_database


def identifier(name):
    return '"' + name.replace('"', '""') + '"'


def installed_sources(game):
    cache = game.parents[1] / "Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus"
    with open_database(cache / "catalog.ndb") as catalog:
        for key, file_hash, extension in catalog.execute("""
            SELECT key, lower(hex(hash)), lower(extension) FROM files_rawtype
            WHERE lower(extension) IN ('.lsc', '.lss') ORDER BY key
        """):
            if not re.fullmatch(r"[0-9a-f]{32}", file_hash):
                raise ValueError(f"invalid catalog hash for {key}")
            yield f"download/{key}", cache / "raw" / f"{file_hash}{extension}"
    for path in sorted((game / "nikke_Data/StreamingAssets/lss").iterdir()):
        if path.suffix.lower() not in {".lsc", ".lss"} or not path.is_file():
            continue
        yield f"loose/{path.name}", path


def stage_scenes(game):
    archive = game / "nikke_Data/StreamingAssets/sd.bin"
    with zipfile.ZipFile(archive) as static_data:
        records = json.loads(static_data.read("CampaignStageTable.json"))["records"]
    by_type = {"Dialog": set(), "FieldTalk": set()}
    for row in records:
        for phase in ("enter", "exit"):
            kind, scene = row.get(f"{phase}_scenario_type"), row.get(f"{phase}_scenario")
            if kind in by_type and scene:
                by_type[kind].add(scene)
    return by_type


def resolve_scene(scene, counts):
    if counts.get(scene):
        return scene
    # Chapter 26 stage IDs have a zero that the locale keys omit.
    alias = re.sub(r"^d_main_26_0([1-9])(?=_|$)", r"d_main_26_\1", scene)
    return alias if counts.get(alias) else None


def field_talk_coverage(output, scenes):
    # FieldTalkTable maps these stage IDs to the corresponding dialog groups.
    # https://github.com/alyyasser/nikke-data/blob/master/staticdata/FieldTalkTable.json
    verified = {"f_subquest_1101_s", "f_subquest_1102_s", "f_subquest_1105_s",
                "f_subquest_1106_s", "f_subquest_1192_s"}
    for scene in sorted(scenes):
        locale_scene = "d" + scene[1:] if scene in verified else scene
        count, = output.execute("""
            SELECT count(*) FROM text
            WHERE table_name = 'Locale_SubScenario' AND scene = ?
              AND (trim(en) <> '' OR trim(ko) <> '' OR alternate_text IS NOT NULL)
        """, (locale_scene,)).fetchone()
        yield scene, locale_scene if count else None, count


def export(game, database_path, report_path):
    scenes = stage_scenes(game)
    source_report = []
    with TemporaryDirectory(dir=database_path.parent, prefix=".extract-") as temporary:
        staged = Path(temporary) / "locale.sqlite3"
        with closing(sqlite3.connect(staged)) as output:
            output.executescript("""
                CREATE TABLE text (
                    source TEXT, table_name TEXT, locale_key TEXT, scene TEXT, ordinal INTEGER,
                    en TEXT, ko TEXT, alternate_locale TEXT, alternate_text TEXT,
                    PRIMARY KEY (source, table_name, locale_key)
                ) WITHOUT ROWID;
                CREATE TABLE campaign (scene TEXT PRIMARY KEY, locale_scene TEXT, text_rows INTEGER NOT NULL);
                CREATE TABLE field_talk (scene TEXT PRIMARY KEY, locale_scene TEXT, text_rows INTEGER NOT NULL);
            """)
            for source, path in installed_sources(game):
                summary = {"source": source, "file": path.name, "tables": []}
                source_report.append(summary)
                if not path.is_file():
                    summary["error"] = "catalog file is absent from the installed cache"
                    continue
                try:
                    with output, open_database(path) as locale:
                        for table, in locale.execute("SELECT name FROM sqlite_schema WHERE type='table'"):
                            quoted = identifier(table)
                            cols = {row[1] for row in locale.execute(f"PRAGMA table_info({quoted})")}
                            if not {"Key", "en", "ko"} <= cols:
                                continue
                            alternatives = [code for code in ("ja", "zh-TW", "zh-CN", "de", "th", "fr", "es") if code in cols]
                            columns = ", ".join(map(identifier, ["Key", "en", "ko", *alternatives]))
                            text_rows = []
                            for key, en, ko, *other in locale.execute(f"SELECT {columns} FROM {quoted}"):
                                prefix, _, suffix = key.rpartition("_")
                                ordinal = int(suffix) if suffix.isascii() and suffix.isdecimal() else None
                                scene = prefix if ordinal is not None else None
                                alternative = (None, None)
                                if not ((en or "").strip() or (ko or "").strip()):
                                    alternative = next(((code, value) for code, value in zip(alternatives, other)
                                                        if (value or "").strip()), alternative)
                                text_rows.append((source, table, key, scene, ordinal, en, ko, *alternative))
                            output.executemany("INSERT INTO text VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", text_rows)
                            summary["tables"].append({
                                "name": table,
                                "rows": len(text_rows),
                                "english": sum(bool((row[5] or "").strip()) for row in text_rows),
                                "korean_fallback": sum(not (row[5] or "").strip() and bool((row[6] or "").strip()) for row in text_rows),
                                "other_fallback": sum(row[7] is not None for row in text_rows),
                            })
                except (OSError, ValueError, sqlite3.Error) as error:
                    summary.update(tables=[], error=str(error))
            counts = dict(output.execute("""
                SELECT scene, count(*) FROM text
                WHERE scene IS NOT NULL AND (trim(en) <> '' OR trim(ko) <> '' OR alternate_text IS NOT NULL)
                GROUP BY scene
            """))
            campaign = []
            for scene in sorted(scenes["Dialog"]):
                locale_scene = resolve_scene(scene, counts)
                campaign.append((scene, locale_scene, counts.get(locale_scene, 0)))
            output.executemany("INSERT INTO campaign VALUES (?, ?, ?)", campaign)
            output.execute("CREATE INDEX text_by_scene ON text(scene, ordinal)")
            field_talk = list(field_talk_coverage(output, scenes["FieldTalk"]))
            output.executemany("INSERT INTO field_talk VALUES (?, ?, ?)", field_talk)
            output.commit()
            check, = output.execute("PRAGMA integrity_check").fetchone()
            if check != "ok":
                raise ValueError(check)
            total, = output.execute("SELECT count(*) FROM text").fetchone()
            sample, = output.execute("""
                SELECT count(*) FROM text
                WHERE table_name = 'Locale_MainScenario' AND scene = 'd_main_01_01_s'
            """).fetchone()
            if not sample:
                raise ValueError("baseline scene d_main_01_01_s was not extracted")
        staged.replace(database_path)
    report = {
        "locale_rows": total,
        "campaign_scenes": len(campaign),
        "campaign_scenes_matched": sum(count > 0 for _, _, count in campaign),
        "campaign_rows": sum(count for _, _, count in campaign),
        "campaign_missing": [scene for scene, _, count in campaign if count == 0],
        "campaign_aliases": {scene: alias for scene, alias, _ in campaign if alias and scene != alias},
        "field_talk_scenes": len(field_talk),
        "field_talk_matched": sum(count > 0 for _, _, count in field_talk),
        "field_talk_rows": sum(count for _, _, count in field_talk),
        "field_talk_missing": [scene for scene, _, count in field_talk if count == 0],
        "field_talk_aliases": {scene: alias for scene, alias, _ in field_talk if alias and scene != alias},
        "baseline_scene": {"id": "d_main_01_01_s", "rows": sample},
        "sources": source_report,
    }
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key != "sources"}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    if any(output.resolve().is_relative_to(args.game.resolve().parents[1]) for output in (args.out, args.report)):
        parser.error("write the corpus and report outside the NIKKE installation")
    export(args.game.resolve(), args.out, args.report)
