/**
 * Impressão em MODO TEXTO para térmicas (ESC/POS).
 *
 * O modo normal desenha o cupom como IMAGEM e o driver manda esse desenho em
 * pedaços para a impressora. Em algumas térmicas um pedaço chega incompleto:
 * a impressora perde a conta, lê o resto do desenho como se fosse letra e
 * saem linhas de caracteres estranhos no meio do cupom.
 *
 * Aqui o cupom (o mesmo HTML que o gestor monta) vira texto puro, impresso com
 * a letra da própria impressora. São uns 2 KB no lugar de dezenas de KB e não
 * existe desenho para embaralhar.
 *
 *  EXTRAIR     código que roda dentro da página e devolve o cupom em linhas
 *  montarBytes linhas → comandos ESC/POS
 *  enviarRaw   manda os bytes direto para a fila da impressora no Windows
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

// ── 1) HTML → linhas (roda dentro da janela escondida) ──────────────────
function _extrair(COLS) {
  if (document.querySelector('img, svg, canvas, picture, object, embed, iframe')) return { imagem: true, linhas: [] };
  const estilo = el => getComputedStyle(el);

  // Tamanho de letra "normal" deste cupom = o que cobre mais caracteres
  const peso = {};
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (tw.nextNode()) {
    const n = tw.currentNode, t = n.nodeValue.trim();
    if (t && !/^(STYLE|SCRIPT)$/.test(n.parentElement.tagName)) {
      const px = Math.round(parseFloat(estilo(n.parentElement).fontSize) * 2) / 2;
      peso[px] = (peso[px] || 0) + t.length;
    }
  }
  const base = Number((Object.entries(peso).sort((a, b) => b[1] - a[1])[0] || [13])[0]) || 13;
  // [largura, altura] em múltiplos da letra da impressora
  const tamanho = px => px / base >= 1.25 ? [2, 2] : (px / base >= 1.15 || px >= 16) ? [1, 2] : [1, 1];

  const vazia = l => l.cs.every(c => c.c === ' ');
  function quebrar(cs, larg) {
    const linhas = [];
    let atual = [];
    const fecha = () => { while (atual.length && atual[atual.length - 1].c === ' ') atual.pop(); linhas.push(atual); atual = []; };
    let i = 0;
    while (i < cs.length) {
      if (cs[i].c === '\n') { fecha(); i++; continue; }
      if (cs[i].c === ' ') { if (atual.length && atual.length < larg) atual.push(cs[i]); i++; continue; }
      let j = i; while (j < cs.length && cs[j].c !== ' ' && cs[j].c !== '\n') j++;
      let palavra = cs.slice(i, j); i = j;
      if (atual.length + palavra.length > larg && atual.length) fecha();
      while (palavra.length > larg) { atual = palavra.slice(0, larg); fecha(); palavra = palavra.slice(larg); }
      atual.push(...palavra);
    }
    if (atual.length) fecha();
    return linhas;
  }

  const ehInline = s => /^(inline|contents|ruby)/.test(s.display);
  const temBorda = (s, lado) => parseFloat(s['border' + lado + 'Width']) > 0 && s['border' + lado + 'Style'] !== 'none' && s['border' + lado + 'Style'] !== 'dotted';

  // Devolve as linhas do bloco. larg = colunas em letra normal.
  function bloco(el, larg) {
    const s = estilo(el), saida = [];
    if (s.display === 'none' || s.visibility === 'hidden') return saida;
    if (el.tagName === 'HR') return [{ sep: true }];
    const recuo = Math.min(8, Math.floor((parseFloat(s.paddingLeft) + Math.max(0, parseFloat(s.marginLeft) || 0)) / 7.5));
    const util = Math.max(8, larg - recuo);
    if (temBorda(s, 'Top')) saida.push({ sep: true });

    // Preço com float:right ao lado do nome: vira uma linha nome ..... preço
    const soltos = [...el.children].filter(f => estilo(f).cssFloat === 'right' && f.textContent.trim());
    if (soltos.length && ![...el.children].some(f => !soltos.includes(f) && !ehInline(estilo(f)) && f.tagName !== 'BR')) {
      const resto = document.createElement('span');
      [...el.childNodes].forEach(n => { if (!soltos.includes(n)) resto.appendChild(n); });
      el.insertBefore(resto, el.firstChild);
      soltos.forEach(f => { f.style.cssFloat = 'none'; });
      if (resto.textContent.trim()) { el.style.display = 'flex'; el.style.justifyContent = 'space-between'; saida.push(...emLinha(el, estilo(el), util)); return saida; }
    }

    const linha = s.display.includes('flex') && !s.flexDirection.startsWith('column');
    if (linha || s.display === 'table-row') saida.push(...emLinha(el, s, util));
    else {
      let corrida = [], maior = [1, 1];
      const solta = () => {
        if (corrida.some(c => c.c !== ' ' && c.c !== '\n')) {
          quebrar(corrida, Math.floor(util / maior[0])).forEach(cs => saida.push({
            cs, tam: maior, alinha: s.textAlign === 'center' || s.textAlign === '-webkit-center' ? 'c' : (s.textAlign === 'right' || s.textAlign === 'end') ? 'r' : 'l',
          }));
        }
        corrida = []; maior = [1, 1];
      };
      const anda = no => {
        for (const f of no.childNodes) {
          if (f.nodeType === 3) {
            const p = estilo(f.parentElement);
            let t = f.nodeValue;
            t = /^pre/.test(p.whiteSpace) ? t.replace(/\r/g, '') : t.replace(/\s+/g, ' ');
            if (p.textTransform === 'uppercase') t = t.toUpperCase();
            if (!t) continue;
            const forte = (parseInt(p.fontWeight) || 400) >= 600;
            if (t.trim()) { const k = tamanho(parseFloat(p.fontSize)); maior = [Math.max(maior[0], k[0]), Math.max(maior[1], k[1])]; }
            for (const c of t) {
              if (c === ' ' && corrida.length && corrida[corrida.length - 1].c === ' ' && !/^pre/.test(p.whiteSpace)) continue;
              corrida.push({ c, b: forte });
            }
          } else if (f.nodeType === 1) {
            if (/^(STYLE|SCRIPT|TITLE|META|LINK)$/.test(f.tagName)) continue;
            if (f.tagName === 'BR') { corrida.push({ c: '\n', b: false }); continue; }
            const fs2 = estilo(f);
            if (fs2.display === 'none') continue;
            if (ehInline(fs2) && ![...f.children].some(x => !ehInline(estilo(x)))) anda(f);
            else { solta(); saida.push(...bloco(f, util)); }
          }
        }
      };
      anda(el); solta();
    }
    if (temBorda(s, 'Bottom')) saida.push({ sep: true });
    if (recuo) saida.forEach(l => { if (!l.sep && l.alinha === 'l') l.cs = [...Array(Math.ceil(recuo / l.tam[0]))].map(() => ({ c: ' ', b: false })).concat(l.cs); });
    return saida;
  }

  // Itens lado a lado (nome ........ preço). A coluna de texto mais comprido
  // fica com a sobra e quebra em mais linhas; as outras ficam inteiras.
  function emLinha(el, s, larg) {
    const cels = [];
    for (const f of el.childNodes) {
      if (f.nodeType === 3 && f.nodeValue.trim()) { const d = document.createElement('span'); f.replaceWith(d); d.appendChild(f); cels.push(d); }
      else if (f.nodeType === 1 && estilo(f).display !== 'none' && f.textContent.trim()) cels.push(f);
    }
    if (!cels.length) return [];
    if (cels.length === 1) {
      const l = bloco(cels[0], larg);
      if (/center|space-around|space-evenly/.test(s.justifyContent)) l.forEach(x => { if (!x.sep) x.alinha = 'c'; });
      return l;
    }
    const nat = cels.map(c => bloco(c, 999).filter(l => !l.sep));
    if (nat.some(n => !n.length)) return cels.flatMap(c => bloco(c, larg));
    const tam = nat.flat().reduce((m, l) => [Math.max(m[0], l.tam[0]), Math.max(m[1], l.tam[1])], [1, 1]);
    const W = Math.floor(larg / tam[0]);
    const comp = nat.map(n => Math.max(...n.map(l => l.cs.length)));
    const flex = s.display === 'table-row' && comp[0] > 3 ? 0 : comp.indexOf(Math.max(...comp)); // tabela: a sobra fica na 1ª coluna, para alinhar as outras
    const fixo = comp.reduce((a, b, i) => i === flex ? a : a + b + 1, 0);
    if (W - fixo < 8) return cels.flatMap(c => bloco(c, larg)); // não cabe lado a lado
    const cabe = comp[flex] <= W - fixo;
    if (cabe && /center/.test(s.justifyContent) && nat.every(n => n.length === 1)) {
      const cs = []; nat.forEach((n, i) => { if (i) cs.push({ c: ' ', b: false }); cs.push(...n[0].cs); });
      return [{ cs, tam, alinha: 'c' }];
    }
    const larguras = comp.map((c, i) => i === flex ? W - fixo : c);
    const cols = nat.map((n, i) => i === flex ? n.flatMap(l => quebrar(l.cs, larguras[i])) : n.map(l => l.cs));
    const alt = Math.max(...cols.map(c => c.length)), out = [];
    for (let r = 0; r < alt; r++) {
      const cs = [];
      cols.forEach((c, i) => {
        if (i) cs.push({ c: ' ', b: false });
        const t = c[r] || [], sobra = Array(Math.max(0, larguras[i] - t.length)).fill({ c: ' ', b: false });
        if (i > flex || (i === flex && i === cols.length - 1 && i > 0 && /space-between/.test(s.justifyContent))) cs.push(...sobra, ...t); else cs.push(...t, ...sobra);
      });
      while (cs.length && cs[cs.length - 1].c === ' ') cs.pop();
      out.push({ cs, tam, alinha: 'l' });
    }
    return out;
  }

  const linhas = [];
  bloco(document.body, COLS).forEach(l => {
    if (l.sep) { if (linhas.length && !linhas[linhas.length - 1].sep) linhas.push({ sep: true }); }
    else if (!vazia(l)) linhas.push({ t: l.cs.map(c => c.c).join(''), b: l.cs.map(c => c.b ? '1' : '0').join(''), tam: l.tam, alinha: l.alinha });
  });
  while (linhas.length && linhas[linhas.length - 1].sep) linhas.pop();
  return { imagem: false, linhas };
}
const EXTRAIR = cols => `(${_extrair.toString()})(${Number(cols) || 48})`;

// ── 2) Linhas → ESC/POS ─────────────────────────────────────────────────
// Página de código 860 (português). As letras mais comuns (é á í ó ú ç â ê ô à)
// têm o mesmo número nas páginas 437 e 850, então saem certas mesmo na
// impressora que ignora o comando de trocar de página.
const CP860 = {
  'Ç':0x80,'ü':0x81,'é':0x82,'â':0x83,'ã':0x84,'à':0x85,'Á':0x86,'ç':0x87,'ê':0x88,'Ê':0x89,'è':0x8A,'Í':0x8B,'Ô':0x8C,'ì':0x8D,
  'Ã':0x8E,'Â':0x8F,'É':0x90,'À':0x91,'È':0x92,'ô':0x93,'õ':0x94,'ò':0x95,'Ú':0x96,'ù':0x97,'Ì':0x98,'Õ':0x99,'Ü':0x9A,'Ù':0x9D,
  'Ó':0x9F,'á':0xA0,'í':0xA1,'ó':0xA2,'ú':0xA3,'ñ':0xA4,'Ñ':0xA5,'ª':0xA6,'º':0xA7,'Ò':0xA9,'½':0xAB,'¼':0xAC,'°':0xF8,
};
const TROCA = { '–':'-','—':'-','−':'-','‐':'-','‑':'-','•':'-','·':'.','“':'"','”':'"','„':'"','‘':"'",'’':"'",'´':"'",'…':'.','×':'x','★':'*','☆':'*','✓':'*','→':'>','›':'>','‹':'<','»':'>','✂':'.','←':'<','\u00a0':' ','\t':' ' };
function byteDe(c) {
  const n = c.codePointAt(0);
  if (n >= 32 && n < 127) return n;
  if (CP860[c] !== undefined) return CP860[c];
  if (TROCA[c]) return TROCA[c].charCodeAt(0);
  const s = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (s.length === 1 && s.charCodeAt(0) >= 32 && s.charCodeAt(0) < 127) return s.charCodeAt(0);
  return -1; // emoji e símbolos que a impressora não tem: some
}

function montarBytes(linhas, cols) {
  const b = [0x1B, 0x40, 0x1C, 0x2E, 0x1B, 0x74, 0x03]; // zera, sai do modo chinês, página 860
  const ALINHA = { l: 0, c: 1, r: 2 };
  for (const l of linhas) {
    if (l.sep) { b.push(0x1B, 0x61, 0, 0x1D, 0x21, 0, 0x1B, 0x45, 0); for (let i = 0; i < cols; i++) b.push(0x2D); b.push(0x0A); continue; }
    let cs = Array.from(l.t).map((c, i) => [byteDe(c), l.b[i] === '1']);
    const comSimbolo = cs.length && cs[0][0] < 0; // "[figura] Rua...": sem a figura, tira também o espaço dela
    cs = cs.filter(x => x[0] >= 0);
    if (comSimbolo) while (cs.length && cs[0][0] === 32) cs.shift();
    if (l.alinha !== 'l') { while (cs.length && cs[0][0] === 32) cs.shift(); while (cs.length && cs[cs.length - 1][0] === 32) cs.pop(); }
    if (!cs.some(x => x[0] !== 32)) continue;
    b.push(0x1B, 0x61, ALINHA[l.alinha] || 0, 0x1D, 0x21, ((l.tam[0] - 1) << 4) | (l.tam[1] - 1));
    let forte = null;
    for (const [n, f] of cs) { if (f !== forte) { b.push(0x1B, 0x45, f ? 1 : 0); forte = f; } b.push(n); }
    b.push(0x0A);
  }
  b.push(0x1B, 0x61, 0, 0x1D, 0x21, 0, 0x1B, 0x45, 0, 0x0A, 0x0A, 0x0A, 0x0A);
  b.push(0x1D, 0x56, 0x42, 0x00); // avança até a guilhotina e corta
  return Buffer.from(b);
}

// ── 3) Bytes → fila da impressora no Windows (RAW, sem passar pelo driver) ──
// Só ASCII aqui: o PowerShell do Windows lê o arquivo na codificação antiga.
// Nome da impressora e caminhos vão por variável de ambiente (aceita acento).
const PS1 = `$ErrorActionPreference = 'Stop'
$src = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class EfRaw {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DOCINFO { public string pDocName; public string pOutputFile; public string pDatatype; }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
  static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)]
  static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
  static extern int StartDocPrinter(IntPtr h, int l, ref DOCINFO d);
  [DllImport("winspool.drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)]
  static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)]
  static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)]
  static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)]
  static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);
  [DllImport("winspool.drv", EntryPoint = "GetDefaultPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
  static extern bool GetDefaultPrinter(StringBuilder s, ref int n);
  static Exception Erro(string onde) { int c = Marshal.GetLastWin32Error(); return new Exception(onde + " (" + c + "): " + new Win32Exception(c).Message); }
  public static int Send(string printer, byte[] data) {
    if (String.IsNullOrEmpty(printer)) {
      int n = 1024; StringBuilder s = new StringBuilder(n);
      if (!GetDefaultPrinter(s, ref n)) throw Erro("GetDefaultPrinter");
      printer = s.ToString();
    }
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw Erro("OpenPrinter");
    try {
      DOCINFO d = new DOCINFO(); d.pDocName = "EstimaFood"; d.pDatatype = "RAW";
      if (StartDocPrinter(h, 1, ref d) == 0) throw Erro("StartDocPrinter");
      int total = 0;
      try {
        if (!StartPagePrinter(h)) throw Erro("StartPagePrinter");
        while (total < data.Length) {
          byte[] resto = new byte[data.Length - total];
          Array.Copy(data, total, resto, 0, resto.Length);
          int w;
          if (!WritePrinter(h, resto, resto.Length, out w) || w <= 0) throw Erro("WritePrinter");
          total += w;
        }
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
      return total;
    } finally { ClosePrinter(h); }
  }
}
'@
$dll = $env:EF_DLL
$ok = $false
if ($dll -and (Test-Path -LiteralPath $dll)) { try { Add-Type -Path $dll; $ok = $true } catch { } }
if (-not $ok) {
  if ($dll) { try { Add-Type -TypeDefinition $src -OutputAssembly $dll -OutputType Library; Add-Type -Path $dll; $ok = $true } catch { } }
  if (-not $ok) { Add-Type -TypeDefinition $src }
}
if (-not $env:EF_ARQ) { Write-Output 'EF_PRONTO'; exit 0 }
try {
  $n = [EfRaw]::Send($env:EF_IMPRESSORA, [System.IO.File]::ReadAllBytes($env:EF_ARQ))
  Write-Output ('EF_OK ' + $n)
} catch { Write-Output ('EF_ERRO ' + $_.Exception.GetBaseException().Message); exit 1 }
`;

function _rodar(arquivo, impressora, pasta, exe) {
  return new Promise((resolve, reject) => {
    const ps1 = path.join(pasta, 'ef-raw.ps1');
    try { fs.writeFileSync(ps1, PS1, 'ascii'); } catch (e) { return reject(e); }
    execFile(exe || 'powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], {
      timeout: 45000, windowsHide: true,
      env: { ...process.env, EF_ARQ: arquivo || '', EF_IMPRESSORA: impressora || '', EF_DLL: path.join(pasta, 'ef-raw-1.dll') },
    }, (err, stdout, stderr) => {
      const s = String(stdout || '');
      if (/EF_OK|EF_PRONTO/.test(s)) return resolve(s.trim());
      const m = s.match(/EF_ERRO (.*)/);
      reject(new Error((m && m[1]) || (err && err.killed && 'demorou demais') || String(stderr || '').trim().slice(0, 300) || (err && err.message) || 'falha no envio'));
    });
  });
}

async function enviarRaw(bytes, impressora, pasta, exe) {
  const arq = path.join(os.tmpdir(), 'ef-raw-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7) + '.bin');
  fs.writeFileSync(arq, bytes);
  try { return await _rodar(arq, impressora, pasta, exe); }
  finally { try { fs.unlinkSync(arq); } catch {} }
}
// Prepara (compila uma vez) para o primeiro cupom não demorar
const preparar = (pasta, exe) => _rodar('', '', pasta, exe);

module.exports = { EXTRAIR, montarBytes, enviarRaw, preparar };
