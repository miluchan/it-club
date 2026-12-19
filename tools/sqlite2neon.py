#!/usr/bin/env python3
"""把手機版 club.db（SQLite）轉成 Neon 可執行的 SQL
用法：python3 tools/sqlite2neon.py club.db > club-import.sql
再把 club-import.sql 貼到 Neon 的 SQL Editor 執行（可重複執行，序號相同會覆蓋）
"""
import sqlite3, sys

def lit(v):
    return "'" + str(v).replace("'", "''") + "'"

db = sqlite3.connect(sys.argv[1] if len(sys.argv) > 1 else "club.db")
db.row_factory = sqlite3.Row
docs = db.execute("SELECT * FROM docs ORDER BY no").fetchall()
atts = db.execute("SELECT * FROM attachments ORDER BY no").fetchall()
out = ["-- 老IT人俱樂部 知識庫 匯入（%d 篇、%d 個附件）" % (len(docs), len(atts)), "BEGIN;"]
for d in docs:
    out.append("INSERT INTO club_docs (no, subject, body, cat, created_by, created_at) VALUES (%s, %s, %s, %s, %s, %s)"
               " ON CONFLICT (no) DO UPDATE SET subject = EXCLUDED.subject, body = EXCLUDED.body, cat = EXCLUDED.cat,"
               " created_by = EXCLUDED.created_by, created_at = EXCLUDED.created_at;"
               % (lit(d["no"]), lit(d["subject"]), lit(d["body"]), lit(d["cat"] or "99"), lit(d["created_by"] or ""), lit(d["created_at"].replace(".", "-"))))
for a in atts:
    out.append("INSERT INTO club_atts (no, doc_no, path) VALUES (%s, %s, %s) ON CONFLICT (no) DO UPDATE SET path = EXCLUDED.path;"
               % (lit(a["no"]), lit(a["doc_no"]), lit(a["path"])))
# 流水號接續：每年取目前最大號
for yy, mx in db.execute("SELECT substr(no,1,2), MAX(CAST(substr(no,3) AS INTEGER)) FROM docs GROUP BY 1"):
    out.append("INSERT INTO club_seq (yy, last) VALUES (%s, %d) ON CONFLICT (yy) DO UPDATE SET last = GREATEST(club_seq.last, EXCLUDED.last);" % (lit(yy), mx))
out.append("COMMIT;")
print("\n".join(out))
