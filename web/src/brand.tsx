import { PRODUCT } from '../../server/brand.ts';

/** The tick an auditor leaves beside a checked entry. */
export const Mark = () => <svg className="mark" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="#0c4a39" /><path d="M13 35.5c5 1.200 8.600 4.800 11 10.600C30 31 38.500 20.500 51.500 13.500 41 24.500 34 37 28.800 51.500c-1 2.800-5.200 2.900-6.300.2C20.300 46 17.500 41.500 12.300 38.300c-1.500-1-.9-3.200.7-2.800z" fill="#e9f7ef" /></svg>;
export const Wordmark = ({ href = '/' }: { href?: string }) => <a className="wordmark" href={href}><Mark />{PRODUCT}</a>;
export { PRODUCT };
