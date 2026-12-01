/* Practice messages: mostly scams, plus a few genuine ones (real: true), so the page teaches what a
 * real message looks like as well as a fake one. Every scam address uses the reserved ".example"
 * domain (RFC 2606); the genuine ones name the organisation's real site. Nothing here is rendered
 * as a link, so nothing can be clicked or loaded.
 *
 * The messages themselves stay in English because that is how they actually arrive in Singapore,
 * whatever language the person reading them speaks. The explanations are translated, since those
 * are the part that has to be understood: lessons_zh and lessons_ms match lessons one for one.
 */
const SAMPLES = [
  {
    channel: "SMS",
    from: "+65 8xxx xxxx",
    text: "[SingPost] Your parcel could not be delivered due to an incomplete address. Pay a S$1.80 redelivery fee within 24 hours or it will be returned.",
    url: "https://singpost-redelivery-sg.example/pay",
    lessons: [
      "SingPost is singpost.com. The link is a different address that only borrows the name.",
      "A tiny fee is used to get your card details. Real couriers do not ask for card payments by SMS link.",
      "A 24-hour deadline is pressure."
    ],
    lessons_zh: [
      "新加坡邮政的网址是 singpost.com。这个链接是另一个地址，只是借用了名字。",
      "小额费用是为了骗取您的银行卡资料。真正的快递公司不会用短信链接要求付款。",
      "“24 小时内”是在施压。"
    ],
    lessons_ms: [
      "SingPost ialah singpost.com. Pautan itu alamat yang berlainan, cuma meminjam namanya.",
      "Bayaran kecil digunakan untuk mendapatkan butiran kad anda. Syarikat kurier sebenar tidak meminta bayaran kad melalui pautan SMS.",
      "Tempoh 24 jam itu ialah tekanan."
    ]
  },
  {
    channel: "SMS",
    from: "LTA-SG",
    text: "You have an unpaid ERP charge of S$34.50. Pay now to avoid a S$200 penalty and demerit points.",
    url: "https://lta-erp-payment.example/pay",
    lessons: [
      "LTA websites end in .gov.sg. This one does not.",
      "Threats about penalties are meant to make you act without thinking."
    ],
    lessons_zh: [
      "陆路交通管理局的网站一律以 .gov.sg 结尾。这个网站不是。",
      "用罚款恐吓，是要让您来不及思考就行动。"
    ],
    lessons_ms: [
      "Laman web LTA berakhir dengan .gov.sg. Yang ini tidak.",
      "Ugutan tentang denda bertujuan membuat anda bertindak tanpa berfikir."
    ]
  },
  {
    channel: "Email",
    from: "IRAS Refund Team <refund@iras-tax-refund.example>",
    text: "Dear taxpayer, you are eligible for a tax refund of S$482.10. Claim before 5pm today or it will expire.",
    url: "https://iras-tax-refund.example/claim",
    lessons: [
      "IRAS only uses .gov.sg addresses and refunds go to your bank account without you clicking anything.",
      "The sender address is not a .gov.sg address either."
    ],
    lessons_zh: [
      "国税局只使用 .gov.sg 网址，而且退税会直接汇入您的银行账户，您无需点击任何链接。",
      "寄件人的地址也不是 .gov.sg 地址。"
    ],
    lessons_ms: [
      "IRAS hanya menggunakan alamat .gov.sg, dan bayaran balik masuk ke akaun bank anda tanpa anda klik apa-apa.",
      "Alamat penghantar juga bukan alamat .gov.sg."
    ]
  },
  {
    real: true,
    channel: "SMS",
    from: "DBS",
    text: "DBS: Your OTP for a card payment of SGD 42.90 to GRAB*SG is 483920. It expires in 5 min. Never share your OTP with anyone, including DBS staff. Did not make this payment? Call the number on the back of your card.",
    url: null,
    lessons: [
      "There is no link. A real one-time PIN message gives you a code and asks you to do nothing else.",
      "It tells you never to share the code, which is exactly what a scammer needs you to do.",
      "It only makes sense if you are paying for something right now. An OTP you did not ask for means someone is trying to use your account: do not share it, and call your bank on the number printed on your card."
    ],
    lessons_zh: [
      "信息里没有链接。真正的一次性密码短信只给您一个验证码，不会要求您做任何其他事。",
      "它提醒您绝不要把验证码告诉任何人，而这正是骗子最想让您做的事。",
      "只有在您正在付款时收到才合理。如果您没有要求却收到一次性密码，说明有人正试图使用您的账户：不要透露它，并拨打您卡背面的号码联系银行。"
    ],
    lessons_ms: [
      "Tiada pautan. Mesej PIN sekali guna yang sebenar hanya memberi anda kod dan tidak meminta anda melakukan apa-apa lagi.",
      "Ia mengingatkan anda supaya jangan sekali-kali berkongsi kod itu, iaitu perkara yang paling diingini oleh penipu.",
      "Ia hanya masuk akal jika anda sedang membuat pembayaran. OTP yang anda tidak minta bermakna seseorang cuba menggunakan akaun anda: jangan kongsikannya, dan hubungi bank anda menggunakan nombor di belakang kad anda."
    ]
  },
  {
    channel: "SMS",
    from: "DBS-ALERT",
    text: "DBS Alert: Your account has been locked due to unusual activity. Verify your identity now to unlock it.",
    url: "https://dbs-sg-verify.example/login",
    lessons: [
      "The real DBS site is dbs.com.sg. Extra words and hyphens around \"dbs\" are a classic sign of a fake.",
      "DBS will not send you a link to log in. Open the DBS app yourself."
    ],
    lessons_zh: [
      "星展银行的真正网址是 dbs.com.sg。在 “dbs” 前后加上多余的字词和连字符，是假网站的典型特征。",
      "星展银行不会发链接让您登录。请自己打开星展银行的应用程序。"
    ],
    lessons_ms: [
      "Laman DBS yang sebenar ialah dbs.com.sg. Perkataan tambahan dan sempang di sekeliling \"dbs\" ialah tanda klasik laman palsu.",
      "DBS tidak akan menghantar pautan untuk anda log masuk. Buka aplikasi DBS sendiri."
    ]
  },
  {
    channel: "WhatsApp",
    from: "+65 9xxx xxxx",
    text: "Your SingPass will be suspended in 24 hours. Please re-verify your identity to continue using government services.",
    url: "https://singpass-reverify.example/",
    lessons: [
      "SingPass only lives at singpass.gov.sg.",
      "SingPass does not expire or suspend you through a message with a link."
    ],
    lessons_zh: [
      "SingPass 只存在于 singpass.gov.sg。",
      "SingPass 不会通过带链接的信息通知您账户过期或被冻结。"
    ],
    lessons_ms: [
      "SingPass hanya wujud di singpass.gov.sg.",
      "SingPass tidak akan luput atau menggantung akaun anda melalui mesej berpautan."
    ]
  },
  {
    real: true,
    channel: "SMS",
    from: "SingPost",
    text: "SingPost: Your item RR123456785SG was delivered to your letterbox on 28 Nov. Track your items at singpost.com. SingPost will never ask you to pay or update your address by SMS.",
    url: "https://www.singpost.com/track-items",
    lessons: [
      "The address is singpost.com, SingPost's real website, written out in full.",
      "It only tells you something. There is no fee, no deadline and nothing to fill in.",
      "Even when a message is genuine, the safest habit is to open the app or type the address yourself rather than tap a link."
    ],
    lessons_zh: [
      "网址是 singpost.com，即新加坡邮政真正的网站，而且完整写出。",
      "它只是通知您，没有费用、没有期限，也不需要填写任何资料。",
      "即使信息是真的，最安全的习惯仍是自己打开应用程序或输入网址，而不是点击链接。"
    ],
    lessons_ms: [
      "Alamatnya ialah singpost.com, laman web sebenar SingPost, ditulis dengan lengkap.",
      "Ia hanya memberitahu anda sesuatu. Tiada bayaran, tiada tarikh akhir dan tiada apa-apa untuk diisi.",
      "Walaupun mesej itu tulen, tabiat paling selamat ialah membuka aplikasi atau menaip alamat sendiri, bukannya menekan pautan."
    ]
  },
  {
    channel: "Carousell chat",
    from: "buyer_8841",
    text: "Hi, I want to buy your item. I paid through Carousell SecurePay. Click here to receive your money.",
    url: "https://carousell-securepay.example/receive/88213",
    lessons: [
      "Carousell payments happen inside the Carousell app, not on a link a buyer sends you.",
      "The link asks for your bank login so the money can be \"released\". It is really taking it."
    ],
    lessons_zh: [
      "Carousell 的付款在 Carousell 应用程序内完成，而不是通过买家发来的链接。",
      "该链接要求您输入银行登录资料，说是为了“放款”，实际上是在取走您的钱。"
    ],
    lessons_ms: [
      "Pembayaran Carousell berlaku di dalam aplikasi Carousell, bukan melalui pautan yang dihantar pembeli.",
      "Pautan itu meminta log masuk bank anda supaya wang boleh \"dilepaskan\". Sebenarnya ia sedang mengambilnya."
    ]
  },
  {
    channel: "WhatsApp",
    from: "+44 7xxx xxxxxx",
    text: "Part-time job! Earn S$300-S$800 daily by liking videos. No experience needed. Join our Telegram group to start today.",
    url: "t.me/example_daily_task_group",
    lessons: [
      "Unknown number, foreign country code, and a job that pays a lot for easy work.",
      "These scams start with small payouts, then ask you to \"top up\" larger amounts.",
      "Real employers do not hire through Telegram groups."
    ],
    lessons_zh: [
      "陌生号码、外国区号，还有一份轻松就能赚大钱的工作。",
      "这类骗局先给您一点小钱，然后要求您“充值”更大的金额。",
      "真正的雇主不会通过 Telegram 群组招聘。"
    ],
    lessons_ms: [
      "Nombor tidak dikenali, kod negara asing, dan kerja yang membayar banyak untuk tugas mudah.",
      "Penipuan ini bermula dengan bayaran kecil, kemudian meminta anda \"tambah nilai\" jumlah yang lebih besar.",
      "Majikan sebenar tidak mengambil pekerja melalui kumpulan Telegram."
    ]
  },
  {
    real: true,
    channel: "SMS",
    from: "gov.sg",
    text: "IRAS: Your Notice of Assessment for Year of Assessment 2026 is ready. Log in to myTax Portal at mytax.iras.gov.sg to view it. IRAS will not ask for your bank details or payment by SMS.",
    url: "https://mytax.iras.gov.sg/",
    lessons: [
      "It comes from the gov.sg sender name, which only Singapore government agencies can send from.",
      "The address ends in .gov.sg, which only the government can register.",
      "It asks you to log in to read a notice, not to pay, claim a refund or reply with your details."
    ],
    lessons_zh: [
      "它来自 gov.sg 发送者名称，只有新加坡政府机构才能使用这个名称发送短信。",
      "网址以 .gov.sg 结尾，只有政府才能注册这类网址。",
      "它只是请您登录查看通知，而不是要求付款、领取退款或回复个人资料。"
    ],
    lessons_ms: [
      "Ia datang daripada nama penghantar gov.sg, yang hanya boleh digunakan oleh agensi kerajaan Singapura.",
      "Alamatnya berakhir dengan .gov.sg, yang hanya boleh didaftarkan oleh kerajaan.",
      "Ia meminta anda log masuk untuk membaca notis, bukan untuk membayar, menuntut bayaran balik atau membalas dengan butiran anda."
    ]
  },
  {
    channel: "Facebook ad",
    from: "Sponsored",
    text: "Guaranteed 30% monthly returns on crypto. Only 12 slots left. Local bank partners. Register now.",
    url: "https://crypto-guaranteed-returns.example/invest",
    lessons: [
      "No investment can guarantee returns. \"Guaranteed\" is a red flag.",
      "Check any investment firm on the MAS Financial Institutions Directory before you pay."
    ],
    lessons_zh: [
      "没有任何投资能保证回报。“保证”二字就是危险信号。",
      "付款前，请先在新加坡金融管理局的金融机构名录中查证该投资公司。"
    ],
    lessons_ms: [
      "Tiada pelaburan yang boleh menjamin pulangan. Perkataan \"dijamin\" ialah tanda bahaya.",
      "Semak mana-mana syarikat pelaburan dalam Direktori Institusi Kewangan MAS sebelum anda membayar."
    ]
  },
  {
    channel: "Email",
    from: "SP Services <billing@spgroup-bill-overdue.example>",
    text: "Your electricity bill of S$212.40 is overdue. Pay now to avoid disconnection within 12 hours.",
    url: "https://spgroup-bill-overdue.example/pay",
    lessons: [
      "SP Group is spgroup.com.sg and spservices.sg. This domain is neither.",
      "Utilities do not disconnect you within hours."
    ],
    lessons_zh: [
      "新能源集团的网址是 spgroup.com.sg 和 spservices.sg。这个域名两者都不是。",
      "水电供应商不会在几小时内就断您的水电。"
    ],
    lessons_ms: [
      "SP Group ialah spgroup.com.sg dan spservices.sg. Domain ini bukan kedua-duanya.",
      "Syarikat utiliti tidak memutuskan bekalan anda dalam beberapa jam."
    ]
  },
  {
    channel: "SMS",
    from: "SHOPEE",
    text: "Congratulations! You have won a S$100 Shopee voucher. Claim it before it expires today.",
    url: "https://shopee-voucher-claim.example/claim",
    lessons: [
      "The real Shopee site is shopee.sg. Prize and voucher links are bait.",
      "Free money plus a deadline is the classic scam recipe."
    ],
    lessons_zh: [
      "虾皮的真正网址是 shopee.sg。奖品和优惠券链接都是诱饵。",
      "免费的钱再加上期限，正是骗局的经典配方。"
    ],
    lessons_ms: [
      "Laman Shopee yang sebenar ialah shopee.sg. Pautan hadiah dan baucar ialah umpan.",
      "Wang percuma ditambah tarikh akhir ialah resipi klasik penipuan."
    ]
  }
];
