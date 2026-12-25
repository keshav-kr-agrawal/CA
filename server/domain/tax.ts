const GST_RATE = 18;

/** Same State: half CGST, half SGST. Different State: IGST. No GSTIN on the firm: no tax is charged. */
export function invoiceTax(taxable: number, firmState: string, placeOfSupply: string, registered: boolean) {
  const none = { cgst_paise: 0, sgst_paise: 0, igst_paise: 0 };
  if (!registered) return none;
  if (firmState !== placeOfSupply) return { ...none, igst_paise: Math.round((taxable * GST_RATE) / 100) };
  const half = Math.round((taxable * GST_RATE) / 200);
  return { ...none, cgst_paise: half, sgst_paise: half };
}
