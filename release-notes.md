## ترتيب كشف المورد

- الكشف بقى مرتب بالأحدث: الأيام الجديدة فوق، وجوه اليوم الواحد آخر سطر اتسجل هو اللي فوق.

## عداد «محتاج تشتري»

- العداد اللي كان اسمه «قربت تخلص» بقى اسمه «محتاج تشتري»: بيعد كل حاجة وصلت للحد الأدنى أو أقل، وتحته مكتوب منهم كام «خلصوا».
- الشارة جنب الصنف بتفضل توضح الحالتين: «خلص» لو الكمية صفر، و«قربت تخلص» لو لسه فيها.

## سطور فواتير المورد مابتتمسحش

- سطر الفاتورة مابقاش بيتمسح نهائي. لو غلطت في سطر بتلغيه: السطر بيفضل في كشف المورد ومكتوب عليه «ملغي» بتاريخ الإلغاء، والكمية اللي كان دخلها المخزن بترجع تخرج منه.
- الصنف نفسه بيفضل في المخزون باسمه حتى لو كميته بقت صفر.
- تحت الكشف قايمة «سطور ملغية» فيها الصنف والكمية والقيمة وتاريخ الإلغاء، وجنب كل سطر «رجّع السطر» بيرجّع السطر والمخزون والحساب زي ما كانوا.

## نفس الصنف مايتكررش

- شراء كاش لعدد أو مادة استهلاكية بنفس الاسم والنوع بيضيف الكمية على نفس السطر، وسعر الشراء بياخد آخر سعر.
- سطر في فاتورة مورد مكتوب كصنف جديد بيدوّر على الصنف في كل المخزون مش جوه الفاتورة بس.

## معرّف جلسة المقارنة

- الهاتف مابقاش بيعمل جلسة. بتدخل معرّف الجلسة اللي اتعمل على الكمبيوتر، وجنب الخانة زرار «لصق المعرّف».

## الأدوات والمستلزمات

- قسم جديد «الأدوات» بيجمع كل اللي بيشتري للمحل ومش بيتحاسب على العميل: أدوات ومواد استهلاكية، وكل صنف بسعره ومورده وتاريخه.
- الشراء من فاتورة المورد أو نقدي من الدرج، والرصيد بيتخصم من الدرج في نفس اللحظة.
- سطر الفاتورة بقى له نوع: قطعة / أداة / مادة استهلاكية، والفاتورة بتوضح نصيب المخزن ونصيب الأدوات.
- الأدوات والمستلزمات مش بتدخل في قيمة المخزون ولا تقرير النواقص.
- مرتجع للمورد من سطر الفاتورة نفسه، بحد أقصى اللي اشترته الفاتورة ناقص اللي رجع قبل كده، وبيتخصم من رصيد المورد.
- المواد الاستهلاكية بتتضاف على الجهاز وقت التجهيز، وتكلفتها بتدخل في تكلفة العملية وربحها، ومش بترجع للمخزن بعد الاستهلاك.
- الضمان بقى بيتحدد في شاشة التجهيز نفسها.

## إصلاحات

- زر الإشعارات العائم بيختفي أثناء فتح أي شاشة أو نافذة فوقه، وبيرجع لما تقفل.
- زر الضمان ظهر في شاشة التجهيز وفي بيانات الجهاز.

## Sync safety

- The home screen counts rejected, filtered, and dropped sync changes and links to their details and actions.
- While both devices are online and both queues are empty, the existing device heartbeat compares five aggregate figures: profit, drawer, stock value, customer balance, and supplier balance. A mismatch names the figure and offers one tap to start the existing full comparison. No customer names or row data are added to the heartbeat.
- Firestore permission refusals for compare requests have a separate Arabic explanation.

### Known release limitation

The release checks validate the repository's `firestore.rules`, but do not deploy rules or verify that Firebase Console has the same rules. Before publishing, open Firebase Console > Build > Firestore Database > Rules for this app's project and compare the deployed rules with the repository's `firestore.rules`. Do not publish if they differ. The one-line source check is `npx tsx tests-android/firestore-rules-proof.ts`.
