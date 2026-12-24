const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('path');
const { BLOG_CONTENT, HOWTO_CONTENT } = require('./content');
const INDUSTRIES = require('./data/industries');
const PROVINCES = require('./data/province-pages');
const CANADA = require('./data/canada-rates');
const pro = require('./lib/pro');
// The Paddle checkout switch (off: every page renders as before; see lib/paddle.js).
const paddle = require('./lib/paddle');
const { renderInvoicePDF, currencySymbol, applyFonts } = require('./lib/pdf');
const LatePay = require('./public/js/late-payment');
const UaeVat = require('./public/js/uae-vat');
const IndiaGst = require('./public/js/india-gst');
const Prefill = require('./public/js/prefill');
const CaTax = require('./public/js/ca-tax');

const app = express();
app.disable('x-powered-by');
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

const SITE_URL = 'https://getinvoicemaker.com';
const INDEXNOW_KEY = '9bae98d6c8b68a7fed8b3a4cec53243f';
// What the Pro plan costs, as stated on the Gumroad checkout. Keep in sync with the product.
const PRO_PRICE = { label: '$9/month', amount: '9', currency: 'USD', period: 'per month, cancel anytime' };

// The province calculator pages must show the same rates as the central table.
PROVINCES.forEach(p => {
  const r = CANADA.PROVINCES.find(x => x.code === p.code);
  if (!r || r.total !== p.combined) throw new Error('Province rate mismatch for ' + p.slug);
  p.rates = r;
});

const COUNTRIES = [
  { slug: 'uk', label: 'UK', fullName: 'United Kingdom', currency: 'GBP', tax: 'VAT', taxRate: 20, idLabel: 'VAT registration number', idPlaceholder: 'GB123456789',
    desc: 'Free UK invoice generator in GBP with a 20% VAT line. Download a PDF invoice in a minute. No signup.' },
  { slug: 'canada', label: 'Canada', fullName: 'Canada', currency: 'CAD', tax: 'GST/HST', taxRate: 5, idLabel: 'GST/HST registration number', idPlaceholder: '123456789 RT0001',
    desc: 'Free Canadian invoice generator in CAD. Pick the province and the GST, HST, PST or QST lines fill in at current rates. Download a PDF. No signup.',
    intro: 'Choose your client\'s province and the invoice gets the right tax lines: one HST line, GST only, or GST plus PST/RST/QST on separate lines.' },
  { slug: 'australia', label: 'Australia', fullName: 'Australia', currency: 'AUD', tax: 'GST', taxRate: 10 },
  { slug: 'netherlands', label: 'Netherlands', fullName: 'Netherlands', currency: 'EUR', tax: 'BTW', taxRate: 21 },
  { slug: 'germany', label: 'Germany', fullName: 'Germany', currency: 'EUR', tax: 'USt', taxRate: 19 },
  { slug: 'new-zealand', label: 'New Zealand', fullName: 'New Zealand', currency: 'NZD', tax: 'GST', taxRate: 15 }
];
// Countries with their own view and route (not views/country.ejs). Their routes and sitemap entries are written out below.
const OWN_PAGE_COUNTRIES = ['netherlands', 'uk', 'australia', 'germany', 'new-zealand'];
const COUNTRY_SOURCES = {
  uk: { name: 'GOV.UK: VAT rates', url: 'https://www.gov.uk/vat-rates' }
};
COUNTRIES.forEach(c => { c.source = COUNTRY_SOURCES[c.slug] || null; });
const COUNTRY_RATES_CHECKED = '7 October 2026';

// Generator presets. Everything the shared generator partial needs comes from here.
const GEN_DEFAULT = {
  key: 'home', currency: 'USD', lang: 'en', taxes: [], items: [{ qty: 1, rate: 100 }],
  itemPlaceholder: 'Service or product description',
  senderIdLabel: 'Tax or business ID', senderIdPlaceholder: 'e.g. VAT GB123456789, ABN, EIN',
  clientIdLabel: 'Client tax ID', clientIdPlaceholder: 'e.g. client VAT number',
  notesPlaceholder: 'Bank details, payment terms, a thank-you note',
  invoicePrefix: 'INV-', provinces: null, province: '', ratesChecked: CANADA.RATES_CHECKED
};
function genConfig(o) { return Object.assign({}, GEN_DEFAULT, o || {}); }
function countryGen(c) {
  const g = { key: 'country-' + c.slug, currency: c.currency, senderIdLabel: c.idLabel || GEN_DEFAULT.senderIdLabel, senderIdPlaceholder: c.idPlaceholder || GEN_DEFAULT.senderIdPlaceholder };
  if (c.slug === 'canada') {
    Object.assign(g, { provinces: CANADA.PROVINCES, taxes: [], clientIdLabel: 'Client business number', clientIdPlaceholder: 'Optional' });
  } else if (c.taxRate) {
    g.taxes = [{ label: c.tax, rate: c.taxRate }];
  }
  return genConfig(g);
}
const NL_GEN = genConfig({
  key: 'netherlands', currency: 'EUR', lang: 'nl-en', taxes: [{ label: 'BTW', rate: 21 }], invoicePrefix: '2026-',
  items: [{ desc: 'Webdesign: homepage en productpagina (uren)', qty: 20, rate: 85 }, { desc: 'Hosting setup', qty: 1, rate: 150 }],
  itemPlaceholder: 'Omschrijving / description',
  senderIdLabel: 'KVK-nummer and btw-id', senderIdPlaceholder: 'KVK 12345678, btw-id NL123456789B01',
  clientIdLabel: 'Client btw-id (required for btw verlegd)', clientIdPlaceholder: 'e.g. NL987654321B01 or DE123456789',
  senderPlaceholder: 'De Vries Design', addressPlaceholder: 'Keizersgracht 112, 1015 CV Amsterdam', clientPlaceholder: 'Bloem & Co B.V.',
  notesPlaceholder: 'Betaling binnen 30 dagen op IBAN NL00 BANK 0123 4567 89 o.v.v. het factuurnummer.'
});
// German invoice (17 Nov 2026): EUR, Umsatzsteuer 19%, German and English labels (lang 'de-en').
const DE_GEN = genConfig({
  key: 'germany', currency: 'EUR', lang: 'de-en', taxes: [{ label: 'Umsatzsteuer / VAT', rate: 19 }], invoicePrefix: '2026-',
  langs: [['de-en', 'Deutsch + English'], ['de', 'Deutsch'], ['en', 'English']],
  items: [{ desc: 'Beratung: Analyse der Lagerprozesse, Stunden', qty: 12, rate: 95 }, { desc: 'Workshop vor Ort, ganztägig', qty: 1, rate: 480 }],
  itemPlaceholder: 'Beschreibung / description',
  senderIdLabel: 'Steuernummer or USt-IdNr.', senderIdRequired: true, senderIdPlaceholder: 'Steuernr. 00/000/00000 or USt-IdNr. DE000000000',
  supplyDateLabel: 'Leistungsdatum / date of supply', supplyDateRequired: true,
  clientIdLabel: 'Client USt-IdNr. (for business clients in other EU countries)', clientIdPlaceholder: 'e.g. DE000000000 or ATU00000000',
  senderPlaceholder: 'Lindner Beratung', addressPlaceholder: 'Beispielstraße 12, 20095 Hamburg', clientPlaceholder: 'Muster Logistik GmbH',
  notesPlaceholder: 'Zahlbar innerhalb von 14 Tagen auf IBAN DE00 0000 0000 0000 0000 00 unter Angabe der Rechnungsnummer.'
});
// New Zealand GST tax invoice (17 Nov 2026): NZD, GST 15%, the heading TAX INVOICE (lang 'en-tax').
const NZ_GEN = genConfig({
  key: 'new-zealand', currency: 'NZD', lang: 'en-tax', taxes: [{ label: 'GST', rate: 15 }], invoicePrefix: 'INV-',
  langs: [['en-tax', 'English, headed TAX INVOICE'], ['en', 'English, headed INVOICE']],
  items: [{ desc: 'Brand identity design: logo and style guide (fixed fee)', qty: 1, rate: 2400 }, { desc: 'Website design, hours', qty: 20, rate: 95 }],
  itemPlaceholder: 'Service or product description',
  senderIdLabel: 'GST number (needed on a tax invoice over $200)', senderIdRequired: true, senderIdPlaceholder: 'Your GST number (may be your IRD number)',
  clientIdLabel: 'Client NZBN', clientIdPlaceholder: 'Over $1,000, the client\'s name and address are enough',
  senderPlaceholder: 'Hinemoa Design Ltd', addressPlaceholder: '14 Example Street, Ponsonby, Auckland 1011', clientPlaceholder: 'Kauri Coffee Roasters Ltd',
  notesPlaceholder: 'Payment within 14 days by bank transfer to 00-0000-0000000-00, quoting the invoice number. All amounts in NZD.'
});
function industryGen(ind) {
  return genConfig({ key: 'industry-' + ind.slug, items: ind.items, itemPlaceholder: ind.itemPlaceholder, notesPlaceholder: ind.notes || GEN_DEFAULT.notesPlaceholder });
}

// Defaults every view can rely on.
app.use((req, res, next) => {
  res.locals.siteUrl = SITE_URL;
  res.locals.checkout = pro.checkoutState();
  res.locals.proPrice = PRO_PRICE;
  res.locals.isPro = false;
  res.locals.canada = CANADA;
  res.locals.paddleCheckout = paddle.enabled();
  if (res.locals.paddleCheckout) res.set('Content-Security-Policy', paddle.CSP);
  next();
});
async function withPro(req, res, next) {
  res.locals.isPro = await pro.isProRequest(req);
  next();
}

const BLOG_POSTS = [
  { slug: 'how-to-write-a-professional-invoice', title: 'How to Write a Professional Invoice: Checklist, Example and Tips', desc: 'The ten things every invoice needs, a worked example, the mistakes that delay payment and five habits that get invoices paid on time.', date: '2026-01-15', updated: '2026-10-09', readTime: '6 min read', category: 'Guide', content: '' },
  { slug: 'invoice-payment-terms-guide', title: 'Invoice Payment Terms: Net 30, Due on Receipt and UK/EU Law', desc: 'What each payment term means (net 14, net 30, due on receipt), what to write on the invoice, the UK and EU legal defaults and early-payment discounts.', date: '2026-01-22', updated: '2026-10-09', readTime: '6 min read', category: 'Guide', content: '' },
  { slug: 'what-is-vat-invoice', title: 'What Is a VAT Invoice? UK Requirements, Example and Time Limits', desc: 'A VAT invoice is what a VAT-registered business gives a VAT-registered customer: the HMRC details, an example, simplified invoices (£250) and the 30-day rule.', date: '2026-01-29', updated: '2026-11-17', readTime: '6 min read', category: 'Tax', content: '' },
  { slug: 'invoice-vs-receipt', title: 'Invoice vs Receipt: Differences, Examples and When You Need Each', desc: 'An invoice asks for payment; a receipt proves it was made. One sale shown as both, when a paid invoice is the receipt, and how long to keep them.', date: '2026-02-12', updated: '2026-10-09', readTime: '5 min read', category: 'Guide', content: '' },
  { slug: 'invoice-number-format', title: 'Invoice Number Format: Rules by Country and Examples', desc: 'How to number invoices: what the UK, EU, Canada, Australia, UAE and India require, formats that work, new-year restarts and cancelled invoices.', date: '2026-03-05', updated: '2026-11-17', readTime: '5 min read', category: 'Guide', content: '' },
  { slug: 'how-to-invoice-international-clients', title: 'How to Invoice International Clients: Tax Wording by Country', desc: 'Invoicing a client abroad: the tax line by country (UK, EU, Canada, Australia) with official sources, plus currency, bank charges and a sample invoice.', date: '2026-03-12', updated: '2026-11-17', readTime: '8 min read', category: 'Guide', content: '' },
];

// Templated pages retired on 8 Oct 2026. Each repeated one layout with a different job title or
// currency (5-gram Jaccard 0.45-0.62 with its siblings), earned 0 impressions in 16 months of Search
// Console data and was "Discovered - currently not indexed" or unknown to Google. Each now points to the
// page that does the same job: freelancer billing for time and project work, the main generator
// (with the currency preset) for everything else. Do not bring back per-title copies of one page.
const RETIRED_PAGES = {
  '/invoice-template-consultant': '/invoice-template-freelancer',
  '/invoice-template-designer': '/invoice-template-freelancer',
  '/invoice-template-developer': '/invoice-template-freelancer',
  '/invoice-template-writer': '/invoice-template-freelancer',
  '/invoice-template-marketing': '/invoice-template-freelancer',
  '/invoice-template-photographer': '/invoice-template-freelancer',
  '/invoice-template-videographer': '/invoice-template-freelancer',
  '/invoice-template-tutor': '/invoice-template-freelancer',
  '/invoice-template-therapist': '/invoice-template-freelancer',
  '/invoice-template-accountant': '/invoice-template-freelancer',
  '/invoice-template-lawyer': '/invoice-template-freelancer',
  '/invoice-template-cleaner': '/invoice-template-freelancer',
  '/invoice-template-contractor': '/',
  '/invoice-template-plumber': '/',
  '/invoice-template-electrician': '/',
  '/invoice-template-mechanic': '/',
  '/invoice-template-landscaper': '/',
  '/invoice-template-restaurant': '/',
  '/free-invoice-generator-usa': '/',
  '/free-invoice-generator-france': '/?currency=EUR',
  // '/free-invoice-generator-uae' came back on 17 Oct 2026 as its own page (UAE tax invoice rules and generator), see below.
  // '/free-invoice-generator-india' came back on 10 Nov 2026 as its own page (GST tax invoice rules and generator), see below.
  // '/free-invoice-generator-germany' came back on 17 Nov 2026 as its own page (German invoice rules, template and generator), see below.
  '/free-invoice-generator-singapore': '/?currency=SGD'
};
Object.entries(RETIRED_PAGES).forEach(([from, to]) => {
  app.get(from, (req, res) => res.redirect(301, to));
});

// Old URLs consolidated into stronger pages (avoids two pages competing for one query).
const BLOG_REDIRECTS = {
  'freelancer-invoice-guide': '/how-to-invoice-as-a-freelancer',
  'gst-hst-pst-canada-invoice-guide': '/how-to-calculate-gst-on-canadian-invoices',
  // 9 Oct 2026, both "Crawled - currently not indexed". 34 of the GST post's 51 impressions in 16 months came
  // from the Canadian guide's own query ("how to calculate gst on canadian invoices?", pos 89 vs 39); its Canada and
  // Australia sections repeated those guides and its India and Singapore notes covered markets retired on 8 Oct.
  'gst-invoice-guide': '/how-to-calculate-gst-on-canadian-invoices',
  // Each of the ten tips summarised a guide that already exists; the ones that did not are now a section of this guide.
  'small-business-invoicing-tips': '/blog/how-to-write-a-professional-invoice',
  // 9 Oct 2026: "URL is unknown to Google". Its four templates now sit in the sending guide with five more.
  'how-to-write-invoice-email': '/how-to-send-an-invoice'
};

// How-to pages folded into stronger guides on 9 Oct 2026 (both "URL is unknown to Google", 0 impressions in 16 months).
const HOWTO_REDIRECTS = {
  '/how-to-create-invoice-without-company': '/how-to-invoice-as-a-freelancer',
  '/how-to-invoice-us-clients-from-uk': '/blog/how-to-invoice-international-clients'
};
Object.entries(HOWTO_REDIRECTS).forEach(([from, to]) => app.get(from, (req, res) => res.redirect(301, to)));

const HOW_TO_PAGES = [
  { slug: 'how-to-invoice-as-a-freelancer', title: 'How to Invoice as a Freelancer (No Company Needed)', desc: 'You can invoice under your own name. What goes on a freelance invoice, when a tax number is needed in five countries, and the steps to getting paid.', updated: '2026-11-17' },
  { slug: 'how-to-make-an-invoice-in-word', title: 'How to Make an Invoice in Word (Template, Formulas and PDF)', desc: 'Make an invoice in Word: start from a template, build the line-item table, total it with =SUM(ABOVE) and F9, save as PDF, and avoid common mistakes.', updated: '2026-10-09' },
  { slug: 'how-to-send-an-invoice', title: 'How to Send an Invoice by Email (Templates and Subject Lines)', desc: 'Send an invoice so it gets paid: the PDF, the right recipient, subject lines, nine email templates from first invoice to final reminder, and supplier portals.', updated: '2026-10-09' },
  { slug: 'how-to-calculate-vat-on-invoice', title: 'How to Calculate VAT on an Invoice (Calculator and Rounding)', desc: 'Add VAT to a price or take it out of a total, line by line or on the invoice total, with HMRC rounding rules, mixed rates, discounts and a calculator.', updated: '2026-11-17' },
  { slug: 'how-to-write-invoice-for-cash-payment', title: 'How to Write an Invoice for Cash Payment (Paid in Cash Wording)', desc: 'Invoice a cash job properly: paid-in-cash wording, an example, the records UK and US tax authorities expect, and the US Form 8300 for cash over $10,000.', updated: '2026-10-09' },
  { slug: 'how-to-charge-late-payment-fee', title: 'How to Charge a Late Payment Fee (Wording and Legal Limits)', desc: 'Charge late fees that hold up: the clause, the invoice line, how to work out the charge, and the rules for business customers in the UK, EU, Canada and US.', updated: '2026-10-09' }
];


const CONTENT_UPDATED = '2026-09-24';
const PAGES_UPDATED = '2026-10-07';
const LEGAL_UPDATED = '2026-11-17';
BLOG_POSTS.forEach(post => {
  if (BLOG_CONTENT[post.slug]) post.content = BLOG_CONTENT[post.slug];
  const words = post.content.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  post.readTime = Math.max(2, Math.round(words / 220)) + ' min read';
  post.updated = post.updated || CONTENT_UPDATED;
});
HOW_TO_PAGES.forEach(page => Object.assign(page, HOWTO_CONTENT[page.slug] || {}, { updated: page.updated || CONTENT_UPDATED }));

['favicon.ico', 'favicon-16x16.png', 'favicon-32x32.png', 'apple-touch-icon.png', 'android-chrome-192x192.png', 'android-chrome-512x512.png'].forEach(f => {
  app.get('/' + f, (req, res) => res.sendFile(path.join(__dirname, 'public', f)));
});
app.get('/' + INDEXNOW_KEY + '.txt', (req, res) => res.type('text/plain').send(INDEXNOW_KEY));

app.get('/', withPro, (req, res) => {
  res.render('index', { industries: INDUSTRIES, countries: COUNTRIES, gen: genConfig() });
});

app.get('/rent-receipt-generator', (req, res) => res.render('rent-receipt'));

// Late payment interest calculator (UK and Ireland). The example starts one month late, worked to today.
app.get('/late-payment-interest-calculator', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const exampleDue = LatePay.addDays(today, -30);
  const example = LatePay.calculate({ country: 'uk', amount: 2400, dueDate: exampleDue, until: today });
  const exampleHref = example.late && !example.error
    ? '/#prefill=' + Prefill.encode({ currency: example.currency, items: LatePay.invoiceLines(example, ''), notes: LatePay.invoiceNotes(example, '') })
    : '#calculator';
  res.render('late-payment-interest-calculator', { L: LatePay, today, exampleDue, exampleStart: LatePay.addDays(today, -60), example, exampleHref });
});

app.get('/how-to-calculate-gst-on-canadian-invoices', (req, res) => {
  res.render('gst-canada-guide', { provinces: PROVINCES, year: CANADA.ratesYear() });
});

app.get('/free-invoice-generator-netherlands', withPro, (req, res) => {
  res.render('netherlands-btw-guide', { gen: NL_GEN });
});

app.get('/free-invoice-generator-uk', (req, res) => res.render('uk-vat-guide'));

// UAE tax invoice (17 Oct 2026). Not a currency copy of the generator: its own tool for the Article 59 particulars
// (VAT rate per line, both TRNs, amounts in AED). Names, TRNs and bank details in the example are made up.
const UAE_EXAMPLE = {
  type: 'tax', currency: 'AED', number: 'INV-2026-0142', issueDate: '2026-10-15', supplyDate: '2026-10-12', discount: '',
  supplierName: 'Sadeem Design Studio FZ-LLC', supplierAddress: 'Office 1204, Example Tower, Dubai', supplierTrn: '100000000000003',
  customerName: 'Marsa Retail Trading LLC', customerAddress: 'Warehouse 7, Example Road, Abu Dhabi', customerTrn: '100000000000005',
  notes: 'Payment within 30 days by bank transfer to IBAN AE00 0000 0000 0000 0000 000, quoting the invoice number.',
  lines: [
    { desc: 'Brand identity design (fixed fee)', qty: 1, price: 8500, vat: 'standard' },
    { desc: 'Website hosting, 12 months', qty: 1, price: 1200, vat: 'standard' },
    { desc: 'Printed brochures', qty: 500, price: 1.8, vat: 'standard' }
  ]
};
app.get('/free-invoice-generator-uae', withPro, (req, res) => {
  const footer = res.locals.isPro ? '' : 'Created with GetInvoiceMaker.com';
  const example = UaeVat.compute(UAE_EXAMPLE);
  res.render('uae-tax-invoice', { U: UaeVat, example, exampleData: UAE_EXAMPLE, sheet: UaeVat.invoiceHTML(example, { footer }), footer });
});

// India GST tax invoice (10 Nov 2026). Not a currency copy of the generator: its own tool for the Rule 46 particulars
// (CGST + SGST or IGST per line, HSN/SAC, place of supply, amount in words). Names and GSTINs in the example are made up;
// the check characters are computed, the PANs inside them are not assignable (the fourth letter is not an entity type).
const IN_EXAMPLE = {
  type: 'tax', supply: 'domestic', copy: 'recipient', roundOff: false, number: '2026-27/042', issueDate: '2026-11-10',
  supplierName: 'Kaveri Design Studio LLP', supplierAddress: '14, Example Layout, Indiranagar, Bengaluru 560038', supplierGstin: '29ABCDE1234F1ZW', supplierState: '29',
  customerName: 'Mysore Retail Traders Pvt Ltd', customerAddress: '8, Example Road, Jayanagar, Bengaluru 560041', customerGstin: '29PQRSA5678K1ZH', placeOfSupply: '29', country: '',
  notes: 'Payment within 30 days by NEFT to account 000000000000, IFSC XXXX0000000, quoting the invoice number.',
  lines: [
    { desc: 'Website design and development (fixed fee)', hsn: '998314', qty: 1, price: 60000, disc: '', gst: 18 },
    { desc: 'Web hosting, 12 months', hsn: '998315', qty: 1, price: 12000, disc: '', gst: 18 },
    { desc: 'Annual maintenance and support, 12 months', hsn: '998313', qty: 1, price: 24000, disc: '', gst: 18 }
  ]
};
app.get('/free-invoice-generator-india', withPro, (req, res) => {
  const footer = res.locals.isPro ? '' : 'Created with GetInvoiceMaker.com';
  const example = IndiaGst.compute(IN_EXAMPLE);
  res.render('india-gst-invoice', { G: IndiaGst, example, exampleData: IN_EXAMPLE, sheet: IndiaGst.invoiceHTML(example, { footer }), footer });
});
app.get('/free-invoice-generator-australia', (req, res) => res.render('australia-gst-guide'));

// Germany (17 Nov 2026, back from the 8 Oct retirement) and New Zealand (new): each its own page with the country's rules from the
// tax authority's pages, a worked example, copyable wording, a template download and a generator preset. Not currency copies.
app.get('/free-invoice-generator-germany', withPro, (req, res) => res.render('germany-rechnung-guide', { gen: DE_GEN }));
app.get('/free-invoice-generator-new-zealand', withPro, (req, res) => res.render('nz-gst-tax-invoice', { gen: NZ_GEN }));

// Rows of the two tables on each province calculator page: tax added to a price, and a total taken back to the price before tax.
const TAX_AMOUNTS = [10, 20, 25, 50, 75, 100, 150, 200, 250, 500, 1000, 1500, 2000, 5000];
const TAX_TOTALS = [10, 20, 50, 100, 200, 500, 1000, 5000];
const PROVINCES_UPDATED = '2026-12-24';
PROVINCES.forEach(prov => {
  const amounts = TAX_AMOUNTS.concat(prov.amounts || []).sort((a, b) => a - b);
  const tables = { add: amounts.map(a => CaTax.split(prov, a, 'add')), remove: TAX_TOTALS.map(a => CaTax.split(prov, a, 'remove')) };
  app.get('/' + prov.slug, (req, res) => {
    const year = CANADA.ratesYear();
    const title = prov.title.replace(' {year}', year ? ' ' + year : '');
    res.render('province-guide', { province: prov, provinces: PROVINCES, year, title, tables, first: CaTax.split(prov, 1000, 'add'), money: CaTax.money, updated: PROVINCES_UPDATED });
  });
});

INDUSTRIES.forEach(ind => {
  app.get('/invoice-template-' + ind.slug, withPro, (req, res) => {
    res.render('industry', { industries: INDUSTRIES, industry: ind, gen: industryGen(ind) });
  });
});

COUNTRIES.forEach(c => {
  if (OWN_PAGE_COUNTRIES.includes(c.slug)) return;
  app.get('/free-invoice-generator-' + c.slug, withPro, (req, res) => {
    res.render('country', { countries: COUNTRIES, country: c, gen: countryGen(c), ratesChecked: COUNTRY_RATES_CHECKED, provinces: PROVINCES });
  });
});

app.get('/blog', (req, res) => res.render('blog-index', { posts: BLOG_POSTS, howTo: HOW_TO_PAGES }));

Object.entries(BLOG_REDIRECTS).forEach(([from, to]) => {
  app.get('/blog/' + from, (req, res) => res.redirect(301, to));
});

BLOG_POSTS.forEach(post => {
  app.get('/blog/' + post.slug, (req, res) => {
    const others = BLOG_POSTS.filter(p => p.slug !== post.slug);
    const relatedPosts = others.filter(p => p.category === post.category).concat(others.filter(p => p.category !== post.category)).slice(0, 3);
    res.render('blog-post', { post, relatedPosts });
  });
});

HOW_TO_PAGES.forEach(page => {
  app.get('/' + page.slug, (req, res) => res.render('how-to', { page, industries: INDUSTRIES, howTo: HOW_TO_PAGES }));
});

app.get('/activate', withPro, (req, res) => res.render('activate'));
app.get('/privacy', (req, res) => res.render('privacy'));
app.get('/terms', (req, res) => res.render('terms'));
app.get('/refund', (req, res) => res.render('refund'));

pro.register(app);

app.post('/api/pdf', async (req, res) => {
  try {
    const isPro = await pro.isProRequest(req);
    renderInvoicePDF(req.body || {}, isPro, res);
  } catch (err) {
    console.error('PDF error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not create the PDF.' });
  }
});

// Older pages (and cached copies of them) post here with a different field layout.
app.post('/generate-pdf', async (req, res) => {
  try {
    let payload = req.body || {};
    if (payload.invoiceData && typeof payload.invoiceData === 'string') {
      try { payload = JSON.parse(payload.invoiceData); } catch (e) { payload = {}; }
    }
    const isPro = await pro.isProRequest(req);
    renderInvoicePDF(payload, isPro, res);
  } catch (err) {
    console.error('PDF error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not create the PDF.' });
  }
});

app.post('/api/rent-receipt-pdf', async (req, res) => {
  try {
    const d = req.body || {};
    const isPro = await pro.isProRequest(req);
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    applyFonts(doc);
    const filename = `rent-receipt-${String(d.receiptNumber || 'draft').replace(/[^a-z0-9-]/gi, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    doc.pipe(res);
    const symbol = currencySymbol(d.currency || 'USD');
    const amount = parseFloat(d.amount) || 0;
    const s = v => (typeof v === 'string' ? v.slice(0, 300) : '');

    doc.fontSize(28).fillColor('#2563eb').text('RENT RECEIPT', 50, 50);
    doc.fontSize(10).fillColor('#666').text(`Receipt #${s(d.receiptNumber)}`, 50, 85);
    doc.fontSize(10).fillColor('#666').text(`Date: ${s(d.receiptDate)}`, 350, 85, { width: 200, align: 'right' });

    let y = 140;
    doc.fontSize(11).fillColor('#666').text('RECEIVED FROM (TENANT)', 50, y);
    doc.fontSize(13).fillColor('#111').text(s(d.tenantName), 50, y + 18);
    y += 60;
    doc.fontSize(11).fillColor('#666').text('PAID TO (LANDLORD)', 50, y);
    doc.fontSize(13).fillColor('#111').text(s(d.landlordName), 50, y + 18);
    y += 60;
    doc.fontSize(11).fillColor('#666').text('PROPERTY ADDRESS', 50, y);
    doc.fontSize(11).fillColor('#111').text(s(d.propertyAddress), 50, y + 18, { width: 500 });
    y += 70;
    doc.fontSize(11).fillColor('#666').text('PERIOD COVERED', 50, y);
    doc.fontSize(11).fillColor('#111').text(`${s(d.periodFrom)} to ${s(d.periodTo)}`, 50, y + 18);
    y += 60;
    doc.rect(50, y, 500, 60).fill('#f3f4f6');
    doc.fillColor('#666').fontSize(11).text('AMOUNT RECEIVED', 70, y + 15);
    doc.fillColor('#111').fontSize(22).text(`${symbol}${amount.toFixed(2)}`, 70, y + 30);
    doc.fillColor('#666').fontSize(10).text(`Payment method: ${s(d.paymentMethod) || 'Cash'}`, 350, y + 35, { width: 180, align: 'right' });
    y += 100;
    doc.fontSize(10).fillColor('#666').text('SIGNATURE (LANDLORD)', 50, y);
    doc.moveTo(50, y + 40).lineTo(250, y + 40).strokeColor('#333').stroke();

    if (!isPro) {
      doc.fontSize(8).fillColor('#999').text('Created with GetInvoiceMaker.com/rent-receipt-generator', 50, 780, { width: 500, align: 'center' });
    }
    doc.end();
  } catch (err) {
    console.error('Rent PDF error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Could not create the PDF.' });
  }
});

app.get('/googlefcff82c355800720.html', (req, res) => { res.type('text/html'); res.send('google-site-verification: googlefcff82c355800720.html'); });
app.get('/googleac988ee36fede317.html', (req, res) => { res.type('text/html'); res.send('google-site-verification: googleac988ee36fede317.html'); });

// Every indexable page with the date its content last changed.
function sitemapEntries() {
  const urls = [
    { loc: '/', lastmod: PAGES_UPDATED },
    { loc: '/how-to-calculate-gst-on-canadian-invoices', lastmod: PROVINCES_UPDATED },
    { loc: '/free-invoice-generator-netherlands', lastmod: '2026-11-17' },
    { loc: '/blog', lastmod: CONTENT_UPDATED },
    { loc: '/late-payment-interest-calculator', lastmod: LatePay.CHECKED },
    { loc: '/rent-receipt-generator', lastmod: '2026-11-10' },
    { loc: '/free-invoice-generator-uk', lastmod: '2026-11-17' },
    { loc: '/free-invoice-generator-australia', lastmod: '2026-11-17' },
    { loc: '/free-invoice-generator-uae', lastmod: '2026-11-10' },
    { loc: '/free-invoice-generator-india', lastmod: '2026-11-10' },
    { loc: '/free-invoice-generator-germany', lastmod: '2026-11-17' },
    { loc: '/free-invoice-generator-new-zealand', lastmod: '2026-11-17' },
    { loc: '/privacy', lastmod: LEGAL_UPDATED },
    { loc: '/terms', lastmod: LEGAL_UPDATED },
    { loc: '/refund', lastmod: LEGAL_UPDATED }
  ];
  INDUSTRIES.forEach(i => urls.push({ loc: '/invoice-template-' + i.slug, lastmod: PAGES_UPDATED }));
  COUNTRIES.forEach(c => {
    if (OWN_PAGE_COUNTRIES.includes(c.slug)) return;
    urls.push({ loc: '/free-invoice-generator-' + c.slug, lastmod: PAGES_UPDATED });
  });
  PROVINCES.forEach(p => urls.push({ loc: '/' + p.slug, lastmod: PROVINCES_UPDATED }));
  BLOG_POSTS.forEach(p => urls.push({ loc: '/blog/' + p.slug, lastmod: p.updated }));
  HOW_TO_PAGES.forEach(p => urls.push({ loc: '/' + p.slug, lastmod: p.updated }));
  return urls;
}
app.get('/sitemap.xml', (req, res) => {
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    sitemapEntries().map(u => '<url><loc>' + SITE_URL + (u.loc === '/' ? '/' : u.loc) + '</loc><lastmod>' + u.lastmod + '</lastmod></url>').join('\n') + '\n</urlset>\n';
  res.set('Content-Type', 'application/xml');
  res.send(xml);
});

app.get('/robots.txt', (req, res) => {
  res.type('text/plain');
  res.send('User-agent: *\nAllow: /\nDisallow: /activate\nDisallow: /api/\n\nSitemap: ' + SITE_URL + '/sitemap.xml\n');
});

app.use((req, res) => {
  res.status(404).render('not-found', { industries: INDUSTRIES });
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, '0.0.0.0', () => console.log('InvoiceMaker running on ' + PORT));
