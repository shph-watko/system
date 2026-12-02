# ORmorstore — Digital Store & Member System

โครงการร้านค้าดิจิทัล ORmorstore สำหรับแอปพรีเมียม เติมเกมแบบแอดมินดำเนินการเอง และฟอนต์ พร้อมระบบสมาชิก Google, ตัวแทน, คำสั่งซื้อ, PromptPay QR, ตรวจสอบสลิป, อีเมล และประกาศพร้อมไฟล์แนบ

## สิ่งที่เตรียมไว้
- หน้าร้านธีมฟ้าพาสเทล–ครีม, แถบเมนูด้านล่าง, หน้าสมาชิก/ตัวแทน/ผู้ดูแล
- ลงชื่อเข้าใช้ด้วย Google เท่านั้น (OIDC)
- D1: `ormorstore-db`
- R2: `ormorstore-assets`
- Worker: `system`
- ประกาศแบบ rich text/HTML, แนบไฟล์, ปักประกาศสำคัญ, พรีวิว PDF และดาวน์โหลดไฟล์
- ไม่มีการเติมเกมอัตโนมัติ — แอดมินรับงานและเปลี่ยนสถานะเอง
- ข้อผิดพลาดที่แสดงต่อผู้ใช้ใช้ข้อความกลาง: “เกิดข้อผิดพลาด ไม่สามารถทำรายการได้”

## ค่าที่เจ้าของร้านต้องตั้งก่อนเปิดใช้จริง

ตั้งค่าผ่าน Worker → Settings → Variables and Secrets หรือใช้คำสั่ง Wrangler:

**Secrets**
- `GOOGLE_CLIENT_ID` — OAuth Client ID จาก Google Cloud Console
- `GOOGLE_CLIENT_SECRET` — OAuth Client Secret
- `ADMIN_EMAILS` — อีเมล Google ของเจ้าของร้าน คั่นด้วย comma (เช่น owner@example.com)
- `SESSION_SECRET` — สตริงสุ่มยาวอย่างน้อย 32 ตัวอักษร
- `GMAIL_USER` — Gmail ที่จะใช้ส่งแจ้งเตือน
- `GMAIL_APP_PASSWORD` — App Password 16 หลักของ Gmail (เปิด 2-Step Verification ก่อน)
- `PROMPTPAY_ID` — หมายเลขพร้อมเพย์ที่ร้านใช้รับเงิน (เบอร์โทร 10 หลักหรือเลขบัตรประชาชน 13 หลัก)

ตัวอย่าง:
```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ADMIN_EMAILS
npx wrangler secret put SESSION_SECRET
npx wrangler secret put GMAIL_USER
npx wrangler secret put GMAIL_APP_PASSWORD
npx wrangler secret put PROMPTPAY_ID
```

**Google OAuth**
1. สร้าง OAuth Client แบบ Web application ใน Google Cloud Console
2. ตั้ง Authorized JavaScript origin เป็นโดเมนเว็บไซต์จริง
3. ตั้ง Authorized redirect URI เป็น `https://<โดเมน>/auth/callback` (หรือ URL `workers.dev` ของ Worker)
4. เปิดใช้ Google Identity / OAuth consent screen และกำหนดสถานะการเผยแพร่ตามกลุ่มผู้ใช้งาน
5. ตั้ง `GOOGLE_CLIENT_ID` และ `GOOGLE_CLIENT_SECRET` เป็น Secrets

**พร้อมเพย์**
- กรอก PromptPay ID ของร้านใน Secret `PROMPTPAY_ID`
- ไปที่หลังบ้าน → ตั้งค่าร้าน → การชำระเงิน เพื่อตั้งชื่อบัญชีและข้อความแนะนำ
- QR ที่ระบบสร้างเป็น QR พร้อมเพย์ตามยอดคำสั่งซื้อ แต่การยืนยันยอดเงินจริงยังเป็นการตรวจสลิปโดยแอดมิน ไม่ใช่การตรวจเงินเข้าอัตโนมัติ

**Gmail**
- เปิด 2-Step Verification ที่บัญชี Google
- สร้าง App Password ชนิด Mail แล้วนำค่ามาใส่ `GMAIL_APP_PASSWORD`
- ตั้ง `GMAIL_USER` เป็นบัญชีเดียวกับที่สร้าง App Password
- หากบัญชี Google ไม่แสดง App Password ให้ตรวจสอบนโยบายบัญชี/Workspace และใช้บริการอีเมลที่รองรับแทน

## เริ่มพัฒนาและ Deploy
```bash
npm install
npx wrangler dev
npx wrangler deploy
```

หากมีการเปลี่ยน schema:
```bash
npx wrangler d1 execute ormorstore-db --remote --file=./migrations/0001_init.sql
```

## หมายเหตุด้านการเปิดใช้งาน
- ต้องกำหนด `ADMIN_EMAILS` ก่อนเจ้าของร้านลงชื่อเข้าใช้ครั้งแรก มิฉะนั้นบัญชีจะเป็นสมาชิกทั่วไป
- ต้องใส่ Google OAuth และ PromptPay ID ก่อนระบบเข้าสู่ระบบ/ออก QR ได้
- การตรวจสลิป, เติมเกม, ดึงอีเมล และอนุมัติถอนเงินเป็นงานแอดมินทั้งหมด
- การชำระเงินไม่มีการยืนยันเงินเข้าอัตโนมัติ จนกว่าจะเชื่อมต่อผู้ให้บริการตรวจรับเงินจริงที่ร้านเลือกใช้
- ไฟล์แนบเก็บใน R2 แบบ private และให้ดาวน์โหลดผ่านสิทธิ์ของแอป
- ควรทดสอบ Google OAuth callback บนโดเมนจริง, การส่ง Gmail, การอัปโหลดไฟล์ และการชำระเงินแบบยอดเล็กก่อนเปิดร้าน
