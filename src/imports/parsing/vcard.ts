export function parseVcard(text: string): { name: string; phone: string }[] {
  return text.split(/BEGIN:VCARD/i).flatMap((card) => {
    const name = /^FN[^:\r\n]*:(.+)$/m.exec(card)?.[1].trim();
    const phone = /^(?:item\d+\.)?TEL[^:\r\n]*:(.+)$/m.exec(card)?.[1].trim();
    return name && phone ? [{ name: name.slice(0, 120), phone: phone.slice(0, 30) }] : [];
  });
}
