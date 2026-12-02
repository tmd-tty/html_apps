#!/usr/bin/env python3
# DB Viewer のテスト用の sqlplus の代わり。標準入力のスクリプトを読み、決まった結果を sqlplus と同じ形(CSV か HTML)で返す。
# 環境変数 MOCK_SQLPLUS_LOG があれば、受け取った引数とスクリプトを追記する。MOCK_NO_CSV があれば、CSV 形式に対応しない古い sqlplus を真似る。
import html, json, os, re, sys

script = sys.stdin.buffer.read().decode('utf-8')
log = os.environ.get('MOCK_SQLPLUS_LOG')
if log:
    with open(log, 'a', encoding='utf-8') as f:
        f.write(json.dumps({'argv': sys.argv[1:], 'nls': os.environ.get('NLS_LANG'), 'script': script}, ensure_ascii=False) + '\n')

out = []
def emit(s=''):
    out.append(s)
def finish(code=0):
    sys.stdout.buffer.write(('\n'.join(out) + '\n').encode('utf-8'))
    sys.exit(code)

m = re.search(r'^CONNECT (\w+)/"([^"]*)"(?:@(\S+))?\r?$', script, re.M)
if not m or m.group(2) == 'wrong':
    emit('ERROR:')
    emit('ORA-01017: ユーザー名/パスワードが無効です。ログオンは拒否されました。')
    finish(1)

no_csv = bool(os.environ.get('MOCK_NO_CSV'))
fmt = 'html' if 'SET MARKUP HTML ON' in script else 'csv'
lines = script.split('\r\n')
begin = next(l for l in lines if l.startswith('PROMPT ###BEGIN'))[7:]
end = next(l for l in lines if l.startswith('PROMPT ###END'))[7:]
i = next(k for k, l in enumerate(lines) if l.startswith('SET MARKUP') and ' ON' in l)
j = next(k for k in range(i + 1, len(lines)) if lines[k] == '/')
sql = '\n'.join(lines[i + 1:j])

emit(begin)
if fmt == 'csv' and no_csv:
    emit('SP2-0158: unknown SET option "CSV"')
    emit('CURRENT_USER')
    emit('------------')
    emit('SCOTT')
    emit(end)
    finish(0)

if 'NO_SUCH' in sql:
    emit('FROM NO_SUCH')
    emit('     *')
    emit('ERROR at line 4:')
    emit('ORA-00942: 表またはビューが存在しません。')
    finish(1)

EMP_COLS = [
    # COLUMN_ID, COLUMN_NAME, DATA_TYPE, DATA_LENGTH, DATA_PRECISION, DATA_SCALE, CHAR_LENGTH, CHAR_USED, NULLABLE, COMMENTS, PK
    [1, 'EMPNO', 'NUMBER', 22, 4, 0, 0, None, 'N', '社員番号', 1],
    [2, 'ENAME', 'VARCHAR2', 30, None, None, 10, 'C', 'Y', '氏名', None],
    [3, 'HIREDATE', 'DATE', 7, None, None, 0, None, 'Y', '入社日', None],
    [4, 'SAL', 'NUMBER', 22, 7, 2, 0, None, 'Y', None, None],
    [5, 'NOTE', 'CLOB', 4000, None, None, 0, None, 'Y', '備考', None],
    [6, 'PHOTO', 'BLOB', 4000, None, None, 0, None, 'Y', None, None],
]

def emp_row(n):
    name = f'NAME{n:03d}'
    if n == 2:
        name = 'A,"B"'  # 区切りと引用符を含む値
    note = None if n % 5 == 0 else (f'1行目\n2行目 {n}' if n == 3 else f'メモ{n}')
    return [n, name, f'2026-04-{(n % 28) + 1:02d} 09:00:00', n * 100 + 0.5 if n != 1 else 0.5, note, f'(BLOB {n} バイト)']

header, rows = ['X'], [[1]]
if 'SELECT USER AS CURRENT_USER' in sql:
    header, rows = ['CURRENT_USER'], [['SCOTT']]
elif 'GROUP BY owner' in sql:
    header, rows = ['OWNER'], [['HR'], ['SCOTT']]
elif 'FROM all_tab_comments' in sql:
    header = ['TABLE_NAME', 'TABLE_TYPE', 'COMMENTS']
    rows = [['DEPT', 'TABLE', '部署'], ['EMP', 'TABLE', '社員'], ['V_EMP', 'VIEW', None]] if "owner = 'SCOTT'" in sql else [['JOBS', 'TABLE', '職種']]
elif 'FROM all_tab_columns' in sql:
    header = ['COLUMN_ID', 'COLUMN_NAME', 'DATA_TYPE', 'DATA_LENGTH', 'DATA_PRECISION', 'DATA_SCALE', 'CHAR_LENGTH', 'CHAR_USED', 'NULLABLE', 'COMMENTS', 'PK']
    rows = EMP_COLS
elif 'COUNT(*)' in sql:
    header, rows = ['CNT'], [[250]]
elif '"SCOTT"."EMP"' in sql:
    header = ['EMPNO', 'ENAME', 'HIREDATE', 'SAL', 'NOTE', 'PHOTO']
    rows = [emp_row(n) for n in range(1, 251)]

# ROWNUM によるページの切り出しを再現する
m1, m2 = re.search(r'ROWNUM <= (\d+)', sql), re.search(r'RN__ > (\d+)', sql)
if m1 and m2:
    hi, lo = int(m1.group(1)), int(m2.group(1))
    rows = [r + [k + 1] for k, r in enumerate(rows)][lo:hi]
    header = header + ['RN__']

def num(v):
    s = repr(v) if isinstance(v, float) else str(v)
    if s.endswith('.0'):
        s = s[:-2]
    return s[1:] if s.startswith('0.') else s  # sqlplus は 0.5 を .5 と書く

if rows:
    if fmt == 'csv':
        q = lambda s: '"' + s.replace('"', '""') + '"'
        emit(','.join(q(h) for h in header))
        for r in rows:
            emit(','.join('' if v is None else num(v) if isinstance(v, (int, float)) else q(v) for v in r))
    else:
        emit('<p>')
        emit('<table border="1" width="90%" align="center" summary="Script output">')
        emit('<tr>')
        for h in header:
            emit(f'<th scope="col">\n{html.escape(h)}\n</th>')
        emit('</tr>')
        for r in rows:
            emit('<tr>')
            for v in r:
                emit('<td>\n' + ('&nbsp;' if v is None else html.escape(num(v) if isinstance(v, (int, float)) else v)) + '\n</td>')
            emit('</tr>')
        emit('</table>')
        emit('<p>')
emit(end)
finish(0)
