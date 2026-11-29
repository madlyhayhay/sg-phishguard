/* Practice scam samples. Every address uses the reserved ".example" domain (RFC 2606) or is shown as text only.
 * Nothing here is rendered as a link, so nothing can be clicked or loaded. */
const SAMPLES = [
  {
    channel: 'SMS',
    from: '+65 8xxx xxxx',
    text: '[SingPost] Your parcel could not be delivered due to an incomplete address. Pay a S$1.80 redelivery fee within 24 hours or it will be returned.',
    url: 'https://singpost-redelivery-sg.example/pay',
    lessons: [
      'SingPost is singpost.com. The link is a different address that only borrows the name.',
      'A tiny fee is used to get your card details. Real couriers do not ask for card payments by SMS link.',
      'A 24-hour deadline is pressure.'
    ]
  },
  {
    channel: 'SMS',
    from: 'LTA-SG',
    text: 'You have an unpaid ERP charge of S$34.50. Pay now to avoid a S$200 penalty and demerit points.',
    url: 'https://lta-erp-payment.example/pay',
    lessons: [
      'LTA websites end in .gov.sg. This one does not.',
      'Threats about penalties are meant to make you act without thinking.'
    ]
  },
  {
    channel: 'Email',
    from: 'IRAS Refund Team <refund@iras-tax-refund.example>',
    text: 'Dear taxpayer, you are eligible for a tax refund of S$482.10. Claim before 5pm today or it will expire.',
    url: 'https://iras-tax-refund.example/claim',
    lessons: [
      'IRAS only uses .gov.sg addresses and refunds go to your bank account without you clicking anything.',
      'The sender address is not a .gov.sg address either.'
    ]
  },
  {
    channel: 'SMS',
    from: 'DBS-ALERT',
    text: 'DBS Alert: Your account has been locked due to unusual activity. Verify your identity now to unlock it.',
    url: 'https://dbs-sg-verify.example/login',
    lessons: [
      'The real DBS site is dbs.com.sg. Extra words and hyphens around "dbs" are a classic sign of a fake.',
      'DBS will not send you a link to log in. Open the DBS app yourself.'
    ]
  },
  {
    channel: 'WhatsApp',
    from: '+65 9xxx xxxx',
    text: 'Your SingPass will be suspended in 24 hours. Please re-verify your identity to continue using government services.',
    url: 'https://singpass-reverify.example/',
    lessons: [
      'SingPass only lives at singpass.gov.sg.',
      'SingPass does not expire or suspend you through a message with a link.'
    ]
  },
  {
    channel: 'Carousell chat',
    from: 'buyer_8841',
    text: 'Hi, I want to buy your item. I paid through Carousell SecurePay. Click here to receive your money.',
    url: 'https://carousell-securepay.example/receive/88213',
    lessons: [
      'Carousell payments happen inside the Carousell app, not on a link a buyer sends you.',
      'The link asks for your bank login so the money can be "released". It is really taking it.'
    ]
  },
  {
    channel: 'WhatsApp',
    from: '+44 7xxx xxxxxx',
    text: 'Part-time job! Earn S$300-S$800 daily by liking videos. No experience needed. Join our Telegram group to start today.',
    url: 't.me/example_daily_task_group',
    lessons: [
      'Unknown number, foreign country code, and a job that pays a lot for easy work.',
      'These scams start with small payouts, then ask you to "top up" larger amounts.',
      'Real employers do not hire through Telegram groups.'
    ]
  },
  {
    channel: 'Facebook ad',
    from: 'Sponsored',
    text: 'Guaranteed 30% monthly returns on crypto. Only 12 slots left. Local bank partners. Register now.',
    url: 'https://crypto-guaranteed-returns.example/invest',
    lessons: [
      'No investment can guarantee returns. "Guaranteed" is a red flag.',
      'Check any investment firm on the MAS Financial Institutions Directory before you pay.'
    ]
  },
  {
    channel: 'Email',
    from: 'SP Services <billing@spgroup-bill-overdue.example>',
    text: 'Your electricity bill of S$212.40 is overdue. Pay now to avoid disconnection within 12 hours.',
    url: 'https://spgroup-bill-overdue.example/pay',
    lessons: [
      'SP Group is spgroup.com.sg and spservices.sg. This domain is neither.',
      'Utilities do not disconnect you within hours.'
    ]
  },
  {
    channel: 'SMS',
    from: 'SHOPEE',
    text: 'Congratulations! You have won a S$100 Shopee voucher. Claim it before it expires today.',
    url: 'https://shopee-voucher-claim.example/claim',
    lessons: [
      'The real Shopee site is shopee.sg. Prize and voucher links are bait.',
      'Free money plus a deadline is the classic scam recipe.'
    ]
  }
];
