// Run: node --test tests/js/*.test.mjs
// Checks the browser importer against the Python importer on the same export zip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { importFiles, sortedDays, parseCsv } from "../../oura_local/static/importer.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PY = `
import json, sys, zipfile, tempfile
from datetime import date
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from oura_local import importer, server
from oura_local.sample import write_sample
tmp = Path(sys.argv[2])
write_sample(tmp / "csv" / "App Data", days=60, end=date(2026, 11, 30), delimiter=";")
# A second export with comma CSVs that overlaps and extends the first.
write_sample(tmp / "csv2" / "App Data", days=10, end=date(2026, 12, 5), delimiter=",")
# A file under Subscriptions/ that both importers must skip.
(tmp / "csv2" / "App Data" / "Subscriptions").mkdir()
(tmp / "csv2" / "App Data" / "Subscriptions" / "dailyactivity.csv").write_text("day,steps\\n2026-12-05,1\\n")
for name in ("csv", "csv2"):
    with zipfile.ZipFile(tmp / f"{name}.zip", "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted((tmp / name).rglob("*.csv")):
            z.write(f, f.relative_to(tmp / name))
importer.run(raw_dir=tmp / "csv", db=tmp / "o.db")
importer.run(raw_dir=tmp / "csv2", db=tmp / "o.db")
print(json.dumps(server.load_data(tmp / "o.db")["days"]))
`;

function fileFrom(path, name) {
  const buf = readFileSync(path);
  return new File([buf], name, { type: "application/zip" });
}

test("browser importer matches the Python importer", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "free-oura-"));
  const py = JSON.parse(execFileSync("python3", ["-c", PY, ROOT, tmp], { maxBuffer: 64 << 20 }).toString());
  let days = new Map();
  ({ days } = await importFiles([fileFrom(join(tmp, "csv.zip"), "a.zip")], days));
  ({ days } = await importFiles([fileFrom(join(tmp, "csv2.zip"), "b.zip")], days));
  const js = sortedDays(days);
  assert.equal(js.length, py.length);
  assert.equal(js.length, 65);
  assert.deepEqual(js, py);
});

test("CSV parser handles quotes, embedded delimiters and a BOM", () => {
  const rows = parseCsv('﻿Day;Contributors;Score\r\n2026-01-01;"{""a"": 1; ""b"": 2}";80\r\n\r\n');
  assert.deepEqual(rows, [{ day: "2026-01-01", contributors: '{"a": 1; "b": 2}', score: "80" }]);
});
