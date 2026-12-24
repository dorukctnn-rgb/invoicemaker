/* Canadian sales tax on one amount: the tax lines, the total and the price before tax.
   Pure functions, no DOM. The province calculator pages use it in the browser, and the server uses it for the first paint
   and for the tables of common amounts, so all of them show the same figures. Node tests load it with require().

   Rounding (Excise Tax Act, s. 165.2): a fraction under half a cent is dropped, half a cent or more counts as a full cent.
   GST and PST/RST/QST are two taxes on two lines, so each is rounded on its own and the total is the sum of the lines shown.
   Going back from a total, the price before tax is the total less those lines. The lines then add up to the total, and a total
   made from a real price gives that price back: true for every price from $0.01 to $5,000 in all six provinces (the test runs
   them all). Plain division is a cent out for about one price in five where there are two taxes. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CaTax = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Dollars to whole cents. toFixed(6) first: 8.47875 * 100 must not become 847.8749999.
  function cents(dollars) { return Math.round(Number((dollars * 100).toFixed(6))); }

  // p: { isHST, gst, pst, combined }, rates in percent.
  // mode 'add': the amount is the price before tax. mode 'remove': the amount is a total that includes the tax.
  // Returns whole cents: { base, taxes: [one per line], tax, total }.
  function split(p, amount, mode) {
    var entered = cents(Math.max(0, Number(amount) || 0));
    var before = mode === 'remove' ? entered / (1 + p.combined / 100) : entered;
    var rates = p.isHST ? [p.combined] : [p.gst, p.pst];
    var taxes = rates.map(function (r) { return cents(before * r / 10000); });
    var tax = taxes.reduce(function (a, b) { return a + b; }, 0);
    return mode === 'remove'
      ? { base: entered - tax, taxes: taxes, tax: tax, total: entered }
      : { base: entered, taxes: taxes, tax: tax, total: entered + tax };
  }

  // 114975 -> "1,149.75"
  function money(c) {
    var s = (c / 100).toFixed(2).split('.');
    return s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + s[1];
  }

  return { cents: cents, split: split, money: money };
});
