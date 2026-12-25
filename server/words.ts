const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const below100 = (n: number): string => (n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`);
function whole(n: number): string {
  const part = (size: number, name: string) => { const k = Math.floor(n / size); n %= size; return k ? `${k > 99 ? whole(k) : below100(k)} ${name}` : ''; };
  return [part(1e7, 'Crore'), part(1e5, 'Lakh'), part(1000, 'Thousand'), part(100, 'Hundred'), below100(n)].filter(Boolean).join(' ');
}
/** "Rupees Seventy Thousand Eight Hundred only", the way an Indian invoice states its total. */
export function rupeesInWords(paise: number): string {
  const rs = Math.floor(paise / 100), p = Math.round(paise % 100);
  return `Rupees ${rs ? whole(rs) : 'Zero'}${p ? ` and ${below100(p)} Paise` : ''} only`;
}
