// Base PDF encodings, glyph-name lookup, predefined CJK/Unicode CMaps, and
// standard-14 ASCII advance widths for optional text extraction.

const MAC_TAIL_NAMES = (
  'space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft ' +
  'parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon ' +
  'less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright ' +
  'asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde ' +
  'Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla ' +
  'eacute egrave ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis ' +
  'otilde uacute ugrave ucircumflex udieresis dagger degree cent sterling section bullet paragraph germandbls registered ' +
  'copyright trademark acute dieresis notequal AE Oslash infinity plusminus lessequal greaterequal yen mu partialdiff ' +
  'summation product pi integral ordfeminine ordmasculine Omega ae oslash questiondown exclamdown logicalnot radical ' +
  'florin approxequal Delta guillemotleft guillemotright ellipsis nonbreakingspace Agrave Atilde Otilde OE oe endash ' +
  'emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency ' +
  'guilsinglleft guilsinglright fi fl daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex ' +
  'Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex apple Ograve Uacute ' +
  'Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron'
).split(' ')

const EXTRA_GLYPH_PAIRS = [
  ['Lslash', '\u0141'], ['lslash', '\u0142'], ['Scaron', '\u0160'], ['scaron', '\u0161'],
  ['Zcaron', '\u017d'], ['zcaron', '\u017e'], ['brokenbar', '\u00a6'], ['Eth', '\u00d0'],
  ['eth', '\u00f0'], ['Yacute', '\u00dd'], ['yacute', '\u00fd'], ['Thorn', '\u00de'],
  ['thorn', '\u00fe'], ['minus', '\u2212'], ['multiply', '\u00d7'], ['onesuperior', '\u00b9'],
  ['twosuperior', '\u00b2'], ['threesuperior', '\u00b3'], ['onehalf', '\u00bd'],
  ['onequarter', '\u00bc'], ['threequarters', '\u00be'], ['franc', '\u20a3'],
  ['Gbreve', '\u011e'], ['gbreve', '\u011f'], ['Idotaccent', '\u0130'],
  ['Scedilla', '\u015e'], ['scedilla', '\u015f'], ['Cacute', '\u0106'], ['cacute', '\u0107'],
  ['Ccaron', '\u010c'], ['ccaron', '\u010d'], ['dcroat', '\u0111'], ['Dcroat', '\u0110'],
  ['Euro', '\u20ac'], ['currency', '\u00a4'], ['nbspace', '\u00a0'], ['nonbreakingspace', '\u00a0'],
  ['sfthyphen', '\u00ad'], ['softhyphen', '\u00ad'], ['hyphentwo', '-'], ['figuredash', '\u2012'],
  ['horizontalbar', '\u2015'], ['middot', '\u00b7'], ['dotlessj', '\u0237'], ['longs', '\u017f'],
  ['ff', 'ff'], ['fi', 'fi'], ['fl', 'fl'], ['ffi', 'ffi'], ['ffl', 'ffl'],
  ['st', 'st'], ['ct', 'ct'], ['IJ', '\u0132'], ['ij', '\u0133'],
  ['Amacron', '\u0100'], ['amacron', '\u0101'], ['Abreve', '\u0102'], ['abreve', '\u0103'],
  ['Aogonek', '\u0104'], ['aogonek', '\u0105'], ['Dcaron', '\u010e'], ['dcaron', '\u010f'],
  ['Emacron', '\u0112'], ['emacron', '\u0113'], ['Ebreve', '\u0114'], ['ebreve', '\u0115'],
  ['Edotaccent', '\u0116'], ['edotaccent', '\u0117'], ['Eogonek', '\u0118'], ['eogonek', '\u0119'],
  ['Ecaron', '\u011a'], ['ecaron', '\u011b'], ['Imacron', '\u012a'], ['imacron', '\u012b'],
  ['Iogonek', '\u012e'], ['iogonek', '\u012f'], ['Lacute', '\u0139'], ['lacute', '\u013a'],
  ['Lcaron', '\u013d'], ['lcaron', '\u013e'], ['Nacute', '\u0143'], ['nacute', '\u0144'],
  ['Ncaron', '\u0147'], ['ncaron', '\u0148'], ['Omacron', '\u014c'], ['omacron', '\u014d'],
  ['Ohungarumlaut', '\u0150'], ['ohungarumlaut', '\u0151'], ['Racute', '\u0154'], ['racute', '\u0155'],
  ['Rcaron', '\u0158'], ['rcaron', '\u0159'], ['Sacute', '\u015a'], ['sacute', '\u015b'],
  ['Scommaaccent', '\u0218'], ['scommaaccent', '\u0219'], ['Tcaron', '\u0164'], ['tcaron', '\u0165'],
  ['Tcommaaccent', '\u021a'], ['tcommaaccent', '\u021b'], ['Umacron', '\u016a'], ['umacron', '\u016b'],
  ['Uring', '\u016e'], ['uring', '\u016f'], ['Uhungarumlaut', '\u0170'], ['uhungarumlaut', '\u0171'],
  ['Uogonek', '\u0172'], ['uogonek', '\u0173'], ['Zacute', '\u0179'], ['zacute', '\u017a'],
  ['Zdotaccent', '\u017b'], ['zdotaccent', '\u017c'],
  ['Alpha', '\u0391'], ['Beta', '\u0392'], ['Gamma', '\u0393'], ['Delta', '\u0394'],
  ['Epsilon', '\u0395'], ['Zeta', '\u0396'], ['Eta', '\u0397'], ['Theta', '\u0398'],
  ['Iota', '\u0399'], ['Kappa', '\u039a'], ['Lambda', '\u039b'], ['Mu', '\u039c'],
  ['Nu', '\u039d'], ['Xi', '\u039e'], ['Omicron', '\u039f'], ['Pi', '\u03a0'],
  ['Rho', '\u03a1'], ['Sigma', '\u03a3'], ['Tau', '\u03a4'], ['Upsilon', '\u03a5'],
  ['Phi', '\u03a6'], ['Chi', '\u03a7'], ['Psi', '\u03a8'], ['Omega', '\u03a9'],
  ['alpha', '\u03b1'], ['beta', '\u03b2'], ['gamma', '\u03b3'], ['delta', '\u03b4'],
  ['epsilon', '\u03b5'], ['zeta', '\u03b6'], ['eta', '\u03b7'], ['theta', '\u03b8'],
  ['iota', '\u03b9'], ['kappa', '\u03ba'], ['lambda', '\u03bb'], ['mu', '\u03bc'],
  ['nu', '\u03bd'], ['xi', '\u03be'], ['omicron', '\u03bf'], ['pi', '\u03c0'],
  ['rho', '\u03c1'], ['sigma1', '\u03c2'], ['sigma', '\u03c3'], ['tau', '\u03c4'],
  ['upsilon', '\u03c5'], ['phi', '\u03c6'], ['chi', '\u03c7'], ['psi', '\u03c8'],
  ['omega', '\u03c9'], ['theta1', '\u03d1'], ['phi1', '\u03d5'], ['omega1', '\u03d6'],
  ['arrowleft', '\u2190'], ['arrowup', '\u2191'], ['arrowright', '\u2192'], ['arrowdown', '\u2193'],
  ['arrowboth', '\u2194'], ['arrowdblleft', '\u21d0'], ['arrowdblright', '\u21d2'],
  ['arrowdblboth', '\u21d4'], ['element', '\u2208'], ['notelement', '\u2209'],
  ['equivalence', '\u2261'], ['similar', '\u223c'], ['congruent', '\u2245'],
  ['proportional', '\u221d'], ['emptyset', '\u2205'], ['intersection', '\u2229'],
  ['union', '\u222a'], ['logicaland', '\u2227'], ['logicalor', '\u2228'],
  ['universal', '\u2200'], ['existential', '\u2203'], ['therefore', '\u2234'],
  ['perpendicular', '\u22a5'], ['angle', '\u2220'], ['minute', '\u2032'], ['second', '\u2033'],
  ['dotmath', '\u22c5'], ['bulletoperator', '\u2219'], ['asteriskmath', '\u2217'],
  ['checkmark', '\u2713'], ['check', '\u2713'], ['CR', ' '],
]

const STANDARD_EXTRA = [
  [0x27, 'quoteright'], [0x60, 'quoteleft'], [0xa1, 'exclamdown'], [0xa2, 'cent'],
  [0xa3, 'sterling'], [0xa4, 'fraction'], [0xa5, 'yen'], [0xa6, 'florin'],
  [0xa7, 'section'], [0xa8, 'currency'], [0xa9, 'quotesingle'], [0xaa, 'quotedblleft'],
  [0xab, 'guillemotleft'], [0xac, 'guilsinglleft'], [0xad, 'guilsinglright'], [0xae, 'fi'],
  [0xaf, 'fl'], [0xb1, 'endash'], [0xb2, 'dagger'], [0xb3, 'daggerdbl'],
  [0xb4, 'periodcentered'], [0xb6, 'paragraph'], [0xb7, 'bullet'], [0xb8, 'quotesinglbase'],
  [0xb9, 'quotedblbase'], [0xba, 'quotedblright'], [0xbb, 'guillemotright'], [0xbc, 'ellipsis'],
  [0xbd, 'perthousand'], [0xbf, 'questiondown'], [0xc1, 'grave'], [0xc2, 'acute'],
  [0xc3, 'circumflex'], [0xc4, 'tilde'], [0xc5, 'macron'], [0xc6, 'breve'],
  [0xc7, 'dotaccent'], [0xc8, 'dieresis'], [0xca, 'ring'], [0xcb, 'cedilla'],
  [0xcd, 'hungarumlaut'], [0xce, 'ogonek'], [0xcf, 'caron'], [0xd0, 'emdash'],
  [0xe1, 'AE'], [0xe3, 'ordfeminine'], [0xe8, 'Lslash'], [0xe9, 'Oslash'],
  [0xea, 'OE'], [0xeb, 'ordmasculine'], [0xf1, 'ae'], [0xf5, 'dotlessi'],
  [0xf8, 'lslash'], [0xf9, 'oslash'], [0xfa, 'oe'], [0xfb, 'germandbls'],
]

const WIN_UNDEF = new Set([0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d])

let glyphMap = null
function getGlyphMap() {
  if (glyphMap) return glyphMap
  const mac = new TextDecoder('macintosh')
  const map = new Map()
  for (let i = 0; i < 95; i += 1) map.set(MAC_TAIL_NAMES[i], String.fromCharCode(32 + i))
  const hi = Uint8Array.from({ length: 128 }, (_, i) => 128 + i)
  for (let i = 0; i < 128; i += 1) {
    const name = MAC_TAIL_NAMES[95 + i]
    if (name === 'apple') continue
    map.set(name, mac.decode(hi.subarray(i, i + 1)))
  }
  for (const [name, text] of EXTRA_GLYPH_PAIRS) map.set(name, text)
  glyphMap = map
  return map
}

function decodeUniHex(hex) {
  let out = ''
  for (let i = 0; i < hex.length; i += 4) {
    const unit = parseInt(hex.slice(i, i + 4), 16)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      if (i + 8 > hex.length) return null
      const low = parseInt(hex.slice(i + 4, i + 8), 16)
      if (low < 0xdc00 || low > 0xdfff) return null
      out += String.fromCharCode(unit, low)
      i += 4
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return null
    } else {
      out += String.fromCharCode(unit)
    }
  }
  return out
}

function singleGlyphToUnicode(name, map) {
  const known = map.get(name)
  if (known !== undefined) return known
  const uni = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(name)
  if (uni) return decodeUniHex(uni[1])
  const u = /^u([0-9A-Fa-f]{4,6})$/.exec(name)
  if (u) {
    const cp = parseInt(u[1], 16)
    if (cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) return String.fromCodePoint(cp)
  }
  return null
}

/** Resolve a PostScript glyph name to Unicode per AGLFN rules, or null if unknown. */
export function glyphNameToUnicode(rawName) {
  if (!rawName || rawName.startsWith('.')) return null
  const map = getGlyphMap()
  const direct = singleGlyphToUnicode(rawName, map)
  if (direct !== null) return direct
  const base = rawName.split('.')[0]
  if (!base) return null
  if (base !== rawName) {
    const stripped = singleGlyphToUnicode(base, map)
    if (stripped !== null) return stripped
  }
  if (!base.includes('_')) return null
  let out = ''
  for (const part of base.split('_')) {
    const piece = singleGlyphToUnicode(part, map)
    if (piece === null) return null
    out += piece
  }
  return out || null
}

const encodingCache = new Map()

/** Return a 256-entry table mapping single-byte codes to Unicode strings or null. */
export function baseEncoding(name) {
  if (encodingCache.has(name)) return encodingCache.get(name)
  const table = new Array(256).fill(null)
  if (name === 'WinAnsiEncoding') {
    const dec = new TextDecoder('windows-1252')
    const one = new Uint8Array(1)
    for (let code = 32; code < 256; code += 1) {
      if (WIN_UNDEF.has(code)) continue
      one[0] = code
      table[code] = dec.decode(one)
    }
  } else if (name === 'MacRomanEncoding') {
    const dec = new TextDecoder('macintosh')
    const one = new Uint8Array(1)
    for (let code = 32; code < 256; code += 1) {
      if (code === 0x7f || code === 0xf0) continue
      if (code === 0xdb) { table[code] = '\u00a4'; continue }
      if (code === 0xde) { table[code] = 'fi'; continue }
      if (code === 0xdf) { table[code] = 'fl'; continue }
      one[0] = code
      table[code] = dec.decode(one)
    }
  } else if (name === 'StandardEncoding') {
    for (let code = 32; code < 127; code += 1) table[code] = String.fromCharCode(code)
    for (const [code, glyph] of STANDARD_EXTRA) table[code] = glyphNameToUnicode(glyph)
  } else if (name === 'PDFDocEncoding') {
    for (let code = 32; code < 127; code += 1) table[code] = String.fromCharCode(code)
    for (let code = 161; code < 256; code += 1) if (code !== 173) table[code] = String.fromCharCode(code)
    table[0xa0] = '\u20ac'
  } else {
    return null
  }
  encodingCache.set(name, table)
  return table
}

const textDecoders = new Map()
function getDecoder(label) {
  let dec = textDecoders.get(label)
  if (!dec) {
    dec = new TextDecoder(label)
    textDecoders.set(label, dec)
  }
  return dec
}

/** Predefined Type 0 CMap decoder, or null when unsupported (e.g. Identity-H without ToUnicode). */
export function cmapDecoder(name) {
  if (!name) return null
  if (/^Uni.*-(?:UCS2|UTF16)(?:-|$)/.test(name)) {
    const dec = getDecoder('utf-16be')
    return { kind: 'utf16', decode: (bytes) => dec.decode(bytes) }
  }
  const cjk = [
    [/^(?:90ms|90msp|90pv)-RKSJ(?:-|$)/, 'shift_jis'],
    [/^(?:GBK|GBKp|GBpc|GB)-EUC(?:-|$)/, 'gbk'],
    [/^(?:ETen|ETenms|B5pc|HKscs)-B5(?:-|$)/, 'big5'],
    [/^(?:KSCms-UHC|KSCpc-EUC|KSC-EUC)(?:-|$)/, 'euc-kr'],
  ].find(([re]) => re.test(name))
  if (!cjk) return null
  const dec = getDecoder(cjk[1])
  return { kind: 'cjk', encoding: cjk[1], decode: (bytes) => dec.decode(bytes) }
}

// ASCII (32..126) advance widths in 1/1000 em for the standard proportional PDF fonts.
const STANDARD_WIDTHS = {
  Helvetica: [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584],
  'Helvetica-Bold': [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584],
  'Times-Roman': [250,333,408,500,500,833,778,180,333,333,500,564,250,333,250,278,500,500,500,500,500,500,500,500,500,500,278,278,564,564,564,444,921,722,667,667,722,611,556,722,722,333,389,722,611,889,722,722,556,722,667,556,611,722,722,944,722,722,611,333,278,333,469,500,333,444,500,444,500,444,333,500,500,278,278,500,278,778,500,500,500,500,333,389,278,500,500,722,500,500,444,480,200,480,541],
  'Times-Bold': [250,333,555,500,500,1000,833,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,930,722,667,722,722,667,611,778,778,389,500,778,667,944,722,778,611,778,722,556,667,722,722,1000,722,722,667,333,278,333,581,500,333,500,556,444,556,444,333,500,556,278,333,556,278,833,556,500,556,556,444,389,333,556,500,722,500,500,444,394,220,394,520],
  'Times-Italic': [250,333,420,500,500,833,778,214,333,333,500,675,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,675,675,675,500,920,611,611,667,722,611,611,722,722,333,444,667,556,833,667,722,611,722,611,500,556,722,611,833,611,556,556,389,278,389,422,500,333,500,500,444,500,444,278,500,500,278,278,444,278,722,500,500,500,500,389,389,278,500,444,667,444,444,389,400,275,400,541],
  'Times-BoldItalic': [250,389,555,500,500,833,778,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,832,667,667,667,722,667,667,722,778,389,500,667,611,889,722,722,611,722,667,556,611,722,667,889,667,611,611,333,278,333,570,500,333,500,500,444,500,444,333,500,556,278,278,500,278,778,556,500,500,500,389,389,278,556,444,667,500,444,389,348,220,348,570],
}

const FONT_ALIASES = new Map([
  ['Helvetica', 'Helvetica'], ['Helvetica-Oblique', 'Helvetica'], ['Arial', 'Helvetica'], ['ArialMT', 'Helvetica'],
  ['Helvetica-Bold', 'Helvetica-Bold'], ['Helvetica-BoldOblique', 'Helvetica-Bold'], ['Arial-BoldMT', 'Helvetica-Bold'],
  ['Times-Roman', 'Times-Roman'], ['Times', 'Times-Roman'], ['TimesNewRoman', 'Times-Roman'], ['TimesNewRomanPSMT', 'Times-Roman'],
  ['Times-Bold', 'Times-Bold'], ['TimesNewRomanPS-BoldMT', 'Times-Bold'],
  ['Times-Italic', 'Times-Italic'], ['TimesNewRomanPS-ItalicMT', 'Times-Italic'],
  ['Times-BoldItalic', 'Times-BoldItalic'], ['TimesNewRomanPS-BoldItalicMT', 'Times-BoldItalic'],
])

/** Return an ASCII width lookup (1/1000 em) for standard-14 fonts, or null. */
export function standardFontWidths(rawBaseFont) {
  if (!rawBaseFont) return null
  const name = rawBaseFont.replace(/^[A-Z]{6}\+/, '')
  if (/^Courier(?:New)?(?:PS)?(?:-(?:Bold)?(?:Oblique|Italic)?(?:MT)?)?$/.test(name)) {
    return () => 600
  }
  const key = FONT_ALIASES.get(name)
  if (!key) return null
  const table = STANDARD_WIDTHS[key]
  return (code) => (code >= 32 && code <= 126 ? table[code - 32] : 556)
}
