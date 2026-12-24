// osascript -l JavaScript quartz.js <pages.json> <font file> <out.pdf>: one page for each text, drawn with Core Text.
ObjC.import('AppKit')
ObjC.import('CoreText')
function run([lists, font, out]) {
  const read = (path) => $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, $()).js
  $.CTFontManagerRegisterFontsForURL($.NSURL.fileURLWithPath(font), $.kCTFontManagerScopeProcess, null)
  const face = $.NSFont.fontWithNameSize('SubsetFixtureTTF', 11)
  if (face.isNil()) throw new Error('font not registered')
  const data = $.NSMutableData.data
  const context = $.CGPDFContextCreate($.CGDataConsumerCreateWithCFData(data), $.CGRectMake(0, 0, 298, 420), $())
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithCGContextFlipped(context, false))
  const attributes = $.NSDictionary.dictionaryWithObjectForKey(face, $.NSFontAttributeName)
  for (const page of JSON.parse(read(lists))) {
    $.CGPDFContextBeginPage(context, $())
    const text = $.NSAttributedString.alloc.performSelectorWithObjectWithObject('initWithString:attributes:', $(page), attributes)
    text.drawInRect($.NSMakeRect(20, 20, 258, 380))
    $.CGPDFContextEndPage(context)
  }
  $.CGPDFContextClose(context)
  data.writeToFileAtomically(out, true)
}
