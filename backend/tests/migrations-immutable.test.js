'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '../..');

const EXPECTED_HASHES = {
  'database/migrations/035_Payments_Deposits.sql': '7d897fc4704713ea04c181418ad78471922ca9991c8ee50b614ebd8f380e7277',
  'database/migrations/036_Clinical_Documents.sql': '77fec85724b204902f3ef3676a3b15b0df7b7db2532a248dee42fb5fcbaa0616',
  'database/migrations/037_Invoice_Issue.sql': '5073ead6256d25242c6c2da793eb54970a20711059b6cee2755120bdc50c9ac4',
  'database/scripts/001_Create_Schema.sql': '563870c7c804c4c6822311a6d4c7cc9f628aebf3c024f6d7b12a43c7c68bab09',
  'database/scripts/002_Create_AI_Knowledge.sql': '68702cd78dedff38ff24228b658c8d5ace3297a2f629e278440c3773dda0327e',
  'database/migrations/003_Expand_Pet_Species_And_Weight.sql': '62a0e0482428cca9abfa63e0f4506bb8e2f83845c9c8dfdf9920cfb397e3a908',
  'database/migrations/004_Roles_Lifecycle.sql': '729207845b099031a1b96897d9f8161900ff954a620ded8539e267b5656e0140',
  'database/migrations/005_Users_TokenVersion.sql': '3641e9ca80e1746efa1e38d18349e31b25c58597f66a64fafcdbea0b524ad2a2',
  'database/migrations/006_Provider_Profile_Legal.sql': 'fa661c5a6bec370f1b973ab6bbf38f009bd680b25f1485fb7476bec88a817c7e',
  'database/migrations/007_Bookings_Lifecycle.sql': '1723c8093208969ba9f4884a8a7b57c84af837dd2517974791b19acaaedf7bf7',
  'database/migrations/008_Photos_Cloud.sql': '8af8c70347449af7827b59a26b9481caa2e5f022c514c977e9ae41ac1a94badf',
  'database/migrations/009_Providers_LicenseDoc.sql': 'ab8ca57ba8a8278f80a85e7756dae03257671d28736dba82c778ef4f7913719d',
  'database/migrations/010_Chat_History.sql': '401489b8da5393649ae78b4c1e22b92fe1fa84523ca9c40dc10c0a7bceddc107',
  'database/migrations/011_Knowledge_Review.sql': 'c788bc35ca9ca5ceacfb6827a8f1ca01a45871e1d508596b084d9f644490008c',
  'database/migrations/012_Provider_Schedules.sql': 'ad0cef5a4f99b14c6606ea39f74d958a9189a36678bfdfa2c482b879f64a59d4',
  'database/migrations/013_Reviews.sql': '3913235b6090ea7926956ba89aa7798ebce57f1aa46dd6190ebd74850e37d369',
  'database/migrations/014_Date_Overrides.sql': 'e278b41b37a232527d3ec0c6c73ebe24e9fb8efcc285c8e39291109281f1ee63',
  'database/migrations/015_Vet_Chain_Foundation.sql': '7e01cc22f8258b3a0eaf6c58477a007d003842cff81cdb0831f01fc488161bba',
  'database/migrations/016_Vet_Schedule_Mode.sql': '826f606d8c056db729335e400eacba631c523b466e9378e821658ea8206aafe5',
  'database/migrations/017_Booking_Transfers.sql': '98d3c3e51932a0d19fbcbb99043e635f2bf912d10591950374d0b429d1086724',
  'database/migrations/018_Independent_Vet.sql': '502252212cc988333bf3fd390c7d2f0c4532d0bee34aa5df413c0cc2f413012b',
  'database/migrations/019_Health_Screening_And_NextVisit.sql': '55017e191ed9b4043d550b8ab284b283a01bcd64d91e8edd12f6373965037d99',
  'database/migrations/020_Vet_Professional_Profile.sql': '808d13d2f4d34af64326779012352af6404ec09566141af59870f3b36e979b33',
  'database/migrations/021_Vet_Documents.sql': '2bb329c845a6eea6b97f8e1292ab944ecb4b002a20e6c308dfa09ec4421e8d1a',
  'database/migrations/022_Notifications.sql': '482d2fdca3cc859ee8066e2b31522423065e22315f31d0e196574e796bf1f013',
  'database/migrations/023_Password_Resets.sql': 'ca847c33000923ff4078a380297079364e126a030080c725a9deb17f927c3779',
  'database/migrations/024_Booking_System_Cancel.sql': 'b05fcbc9c578eb13db9486c2aed7c2a73e6744d1e9dade8266fbe8393398bccb',
  'database/migrations/025_Booking_Reminders.sql': 'a631d891ed67552a6c4c36650385d5727985a4819ef268d441cfe68b5733d9f5',
  'database/migrations/026_Slot_Grid_90.sql': '5f8d0e1742d5e7289e2317558bb375535ddab42be29ef43ac566ca595836bff7',
  'database/migrations/027_Remove_Emergency.sql': 'f37186b3561411096bd8865cba5be78077e641d2e1674cade6f3aa70a46d16cd',
  'database/migrations/028_Service_Duration.sql': '3161ab1d6ecf1ac810120b14bd517e890f197c124250f8988f2b258745ef63de',
  'database/migrations/029_Drop_Vet_Slot_Unique.sql': '800fe576c027b1569ad30261af708ab26cba008a5efd00a19e8785a538117cc9',
  'database/migrations/030_Vet_Work_Mode.sql': 'b0b255e1bfc404243c35cb72414e0e310fb15b40f419b0027820426af551e53f'
};

function computeChecksum(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

test('Applied migrations 001-028 are immutable (SHA-256 matches)', () => {
  for (const [relPath, expected] of Object.entries(EXPECTED_HASHES)) {
    const absPath = path.join(ROOT, relPath);
    assert.ok(fs.existsSync(absPath), `Missing migration file: ${relPath}`);
    const actual = computeChecksum(absPath);
    assert.equal(actual, expected, `Checksum mismatch for ${relPath}`);
  }
});
