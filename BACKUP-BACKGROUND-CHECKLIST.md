# النسخة الاحتياطية في الخلفية — اختبار سريع

خمس خطوات، كل واحدة أقل من دقيقة. المطلوب إنك تعملها على الموبايل بعد ما تنزّل النسخة الجديدة، وتبعتلنا «تمام» أو «وقف عند رقم كذا».

قبل ما تبدأ: افتح التطبيق مرة، وفي الإعدادات اتأكد إن «النسخة الاحتياطية» فيها زر «إنشاء نسخة» وإن Google متصل (المزامنة مربوطة).

---

## ١. نسخة عادية، والرفع يكمل
1. اضغط «إنشاء نسخة».
2. أول ما تبدأ، اطلع من الشاشة دي وشوف شاشة تانية (الرئيسية مثلًا).
3. استنى لحد ما تظهر رسالة «تم حفظ النسخة الاحتياطية في Google Drive».

**المتوقع:** الشريط العلوي بيفضل يقول «جاري تجهيز النسخة…» بنسبة بتزيد، والرسالة بتظهر عادي وإنت مش واقف على شاشة الإعدادات.
**لو حصل غير كده:** قوللنا وقفت فين (الشريط اختفى؟ النسبة وقفت عند رقم؟ مفيش رسالة؟).

## ٢. تقفل التطبيق في نص الرفع
1. اضغط «إنشاء نسخة» تاني.
2. أول ما النسبة تبدأ تتحرك، اطلع من التطبيق خالص (زرار الهوم، مش ترجع لورا).
3. استنى ١٠ ثواني، وافتح التطبيق تاني.

**المتوقع:** النسخة تكمل لوحدها، والرسالة تظهر، ومفيش نسخة مكررة في Drive.
**لو حصل غير كده:** قوللنا لو لقيت نسختين في Drive، أو لو مفيش رسالة خالص.

## ٣. تمسح التطبيق من قائمة التطبيقات المفتوحة
1. اضغط «إنشاء نسخة».
2. أول ما النسبة تتحرك، افتح قائمة التطبيقات المفتوحة (المربع) وامسح التطبيق من فوق.
3. افتح التطبيق تاني واستنى ١٠ ثواني.

**المتوقع:** النسخة تكمل في الخلفية، أو تكمل أول ما تفتح التطبيق — وفي الحالتين رسالة نجاح واحدة، ونسخة واحدة في Drive.
**لو حصل غير كده:** قوللنا لو النسخة ضاعت (مفيش نسخة في Drive ومفيش رسالة).

## ٤. ريستارت الموبايل في نص الرفع
1. اضغط «إنشاء نسخة».
2. أول ما النسبة تتحرك، اعمل ريستارت للموبايل.
3. بعد ما يفتح، افتح التطبيق واستنى دقيقة.

**المتوقع:** النسخة تكمل لوحدها وتظهر رسالة النجاح، ونسخة واحدة بس في Drive.
**لو حصل غير كده:** قوللنا لو مفيش نسخة خالص بعد الريستارت.

## ٥. الضغط مرتين بسرعة
1. اضغط «إنشاء نسخة» مرتين ورا بعض بسرعة.

**المتوقع:** نسخة واحدة بس، وشريط واحد.
**لو حصل غير كده:** قوللنا لو لقيت نسختين في Drive بنفس الوقت.

---

## ملاحظة واحدة على شاومي
عشان النسخة تكمل والموبايل مقفول أو بعد الريستارت، لازم النظام يسمح للتطبيق يشتغل في الخلفية:
**الإعدادات → التطبيقات → Fix Manager → توفير الطاقة → «بدون قيود»**، وكمان **التشغيل التلقائي (Autostart)** مقفول على «مسموح».
من غير الخطوة دي، شاومي ممكن تقتل النسخة في الخلفية، وده مش عيب في التطبيق.

---

## What each check proves (for the record, not for him)

1. The stage notification and the completion message do not depend on the settings screen being open (the service holds the process, the notification is native).
2. A process that is paused, not killed: the copy and the upload finish, and the queued WorkManager job does not produce a second upload (KEEP + cancel-on-verify).
3. A process killed from Recents: the foreground path dies, the Worker finishes the owed upload, and exactly one Drive file exists.
4. A reboot mid-upload: only WorkManager can carry this — it is the reason the dependency exists. The Xiaomi whitelist is part of the test, not an excuse.
5. Two presses: one unique work, one copy. This is the "never a second copy over a live one" rule seen from the outside.

Anything that fails here is a device fact no Node proof can reach: the Worker, the service, the notifications and WorkManager's persistence are all Android's.
