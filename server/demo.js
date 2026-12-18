// Fylder databasen med opdigtede demodata (ingen rigtige personer eller biler).
// Brug:  npm run demo
import { importData } from './import-lib.js';
import { db, today } from './db.js';
import { ensureAdmin, hashPin } from './auth.js';
import { lavDemoData } from '../public/shared/demodata.js';

importData(lavDemoData(today()), { standardPin: '1234' });
ensureAdmin();
const admin = db.prepare("SELECT id FROM users WHERE name = 'Administrator'").get();
if (admin) db.prepare('UPDATE users SET pin_hash=? WHERE id=?').run(hashPin('0000'), admin.id);
console.log('Demo-login: vælg fx "Anna Demo" med PIN 1234, eller "Administrator" med PIN 0000.');
