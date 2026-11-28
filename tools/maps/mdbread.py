"""Minimal read-only Jet 4 (Access 2000-2003) .mdb reader. Dumps tables to JSON."""
import struct, sys, json, datetime

class MDB:
    def __init__(self, path):
        self.buf = open(path, 'rb').read()
        ver = self.buf[0x14]
        if ver == 0:
            raise SystemExit("Jet3 not supported")
        self.ps = 4096
        self.npages = len(self.buf) // self.ps
        # map tdef page -> list of data pages
        self.data_pages = {}
        for p in range(self.npages):
            pg = self.page(p)
            if pg[0] == 1 and pg[1] == 1:
                t = struct.unpack_from('<I', pg, 4)[0]
                self.data_pages.setdefault(t, []).append(p)

    def page(self, n):
        return self.buf[n * self.ps:(n + 1) * self.ps]

    def read_tdef(self, pgno):
        pg = self.page(pgno)
        assert pg[0] == 2, f"page {pgno} not tdef"
        data = bytearray(pg)
        nxt = struct.unpack_from('<I', pg, 4)[0]
        while nxt:
            p = self.page(nxt)
            data += p[8:]
            nxt = struct.unpack_from('<I', p, 4)[0]
        d = bytes(data)
        num_var = struct.unpack_from('<H', d, 43)[0]
        num_cols = struct.unpack_from('<H', d, 45)[0]
        num_real_idx = struct.unpack_from('<I', d, 51)[0]
        off = 63 + num_real_idx * 12
        cols = []
        for i in range(num_cols):
            c = d[off:off + 25]
            cols.append(dict(type=c[0], num=struct.unpack_from('<H', c, 5)[0],
                             var=struct.unpack_from('<H', c, 7)[0],
                             flags=c[15], fixed_off=struct.unpack_from('<H', c, 21)[0],
                             len=struct.unpack_from('<H', c, 23)[0]))
            off += 25
        for c in cols:
            ln = struct.unpack_from('<H', d, off)[0]
            c['name'] = d[off + 2:off + 2 + ln].decode('utf-16-le')
            off += 2 + ln
        return cols

    def text(self, b):
        if len(b) >= 2 and b[0] == 0xFF and b[1] == 0xFE:
            out, comp, i = [], True, 2
            while i < len(b):
                if b[i] == 0:
                    comp = not comp; i += 1; continue
                if comp:
                    out.append(chr(b[i])); i += 1
                else:
                    if i + 1 >= len(b): break
                    out.append(b[i:i + 2].decode('utf-16-le')); i += 2
            return ''.join(out)
        return b.decode('utf-16-le', errors='replace')

    def row_bytes(self, ptr):
        rown, pgn = ptr & 0xFF, ptr >> 8
        pg = self.page(pgn)
        start = struct.unpack_from('<H', pg, 14 + rown * 2)[0] & 0x1FFF
        end = self.ps if rown == 0 else struct.unpack_from('<H', pg, 14 + (rown - 1) * 2)[0] & 0x1FFF
        return pg[start:end]

    def memo(self, b):
        ln = struct.unpack_from('<I', b, 0)[0]
        flag, ln = ln & 0xC0000000, ln & 0x3FFFFFFF
        if flag & 0x80000000:
            return b[12:12 + ln]
        ptr = struct.unpack_from('<I', b, 4)[0]
        if flag & 0x40000000:
            return self.row_bytes(ptr)[:ln]
        out = b''
        while ptr and len(out) < ln:
            r = self.row_bytes(ptr)
            ptr = struct.unpack_from('<I', r, 0)[0]
            out += r[4:]
        return out[:ln]

    def value(self, c, b):
        t = c['type']
        if t == 2: return b[0]
        if t == 3: return struct.unpack('<h', b[:2])[0]
        if t == 4: return struct.unpack('<i', b[:4])[0]
        if t == 5: return struct.unpack('<q', b[:8])[0] / 10000
        if t == 6: return struct.unpack('<f', b[:4])[0]
        if t == 7: return struct.unpack('<d', b[:8])[0]
        if t == 8:
            v = struct.unpack('<d', b[:8])[0]
            return (datetime.datetime(1899, 12, 30) + datetime.timedelta(days=v)).isoformat()
        if t == 10: return self.text(b)
        if t == 12: return self.text(self.memo(b)) if b else ''
        if t == 11: return f"<ole {len(b)} bytes>"
        return b.hex()

    def rows(self, tdef_pg):
        cols = self.read_tdef(tdef_pg)
        out = []
        for p in self.data_pages.get(tdef_pg, []):
            pg = self.page(p)
            n = struct.unpack_from('<H', pg, 12)[0]
            prev_end = self.ps
            for r in range(n):
                raw = struct.unpack_from('<H', pg, 14 + r * 2)[0]
                start = raw & 0x1FFF
                end = prev_end
                prev_end = start
                if raw & 0xC000:  # deleted or overflow pointer
                    continue
                row = pg[start:end]
                ncols = struct.unpack_from('<H', row, 0)[0]
                bm = (ncols + 7) // 8
                nullmask = row[len(row) - bm:]
                def present(i):
                    return (nullmask[i // 8] >> (i % 8)) & 1 if i // 8 < len(nullmask) else 0
                varoffs = []
                if any(not (c['flags'] & 1) for c in cols):
                    nvar = struct.unpack_from('<H', row, len(row) - bm - 2)[0]
                    for i in range(nvar + 1):
                        varoffs.append(struct.unpack_from('<H', row, len(row) - bm - 4 - 2 * i)[0])
                rec = {}
                for c in cols:
                    isnull = not present(c['num'])
                    if c['type'] == 1:
                        rec[c['name']] = not isnull; continue
                    if isnull:
                        rec[c['name']] = None; continue
                    if c['flags'] & 1:  # fixed
                        o = 2 + c['fixed_off']
                        rec[c['name']] = self.value(c, row[o:o + c['len']])
                    else:
                        v = c['var']
                        if v + 1 >= len(varoffs):
                            rec[c['name']] = None; continue
                        rec[c['name']] = self.value(c, row[varoffs[v]:varoffs[v + 1]])
                out.append(rec)
        return cols, out

    def tables(self):
        _, objs = self.rows(2)
        return {o['Name']: o['Id'] & 0xFFFFFF for o in objs if o.get('Type') == 1}

if __name__ == '__main__':
    m = MDB(sys.argv[1])
    tabs = m.tables()
    if len(sys.argv) == 2:
        for k, v in sorted(tabs.items()):
            if not k.startswith('MSys'):
                cols, rows = m.rows(v)
                print(k, len(rows), [c['name'] for c in cols])
    else:
        result = {}
        for t in sys.argv[3:]:
            cols, rows = m.rows(tabs[t])
            result[t] = rows
        json.dump(result, open(sys.argv[2], 'w'), indent=1, ensure_ascii=False)
