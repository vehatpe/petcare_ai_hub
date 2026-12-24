'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {startTestApp} = require('./helpers/harness');
const {makeToken} = require('./helpers/test-harness');
const {laneUsed, chooseVet} = require('../src/utils/booking-allocation');
const {stayFits} = require('../src/utils/booking-stay');
const {createHealthService} = require('../src/services/health.service');
const {createNotificationService} = require('../src/services/notification.service');

const date='2026-06-13';
const next='2026-06-14';
const uid=()=>crypto.randomUUID();

async function setup(t) {
  const app=await startTestApp({now:'2026-06-10T03:00:00Z',env:{
    BOOKING_DURABLE_NOTIFICATIONS:'true',BOOKING_AUTO_ALLOCATE:'true',BOOKING_VET_TRAVEL_MINUTES:'30',BOOKING_REQUIRE_STAY_DATES:'true',BOOKING_PROTECT_ACTIVE_PETS:'true'
  }});
  t.after(app.close);
  const {state}=app.testHelpers;
  for (const [id,parent] of [['p23-a',null],['p23-b','p23-a'],['p23-empty',null]]) state.providers.push({id,parentProviderId:parent,name:id,area:'Hà Nội',isActive:true,isSample:false});
  for (const [id,providerId,category,durationMinutes,slotCapacity] of [
    ['med45','p23-a','medical',45,5],['med90','p23-a','medical',90,5],
    ['branch-med','p23-b','medical',45,5],['empty-med','p23-empty','medical',45,5],
    ['hotel23','p23-a','hotel',30,1],['spa23','p23-a','grooming',30,2]
  ]) state.services.push({id,providerId,category,categoryLabel:category,name:id,durationMinutes,slotCapacity,priceVnd:100000,unit:category==='hotel'?'đêm':'lượt',active:true,isSample:false});
  function staff(role, providerId) {
    const id=uid();const user={id,role,providerId,status:'active',fullName:role+' test',email:id+'@example.test',phone:'098'+String(state.users.length).padStart(7,'0'),orgLicenseExpiresOn:'2027-01-01'};
    state.users.push(user);return {user,token:makeToken(user,app.config)};
  }
  const provider=staff('provider','p23-a'), providerB=staff('provider','p23-b'), vet=staff('vet','p23-a');
  for(const providerId of ['p23-a','p23-b']) state.vetFacilities.push({vetId:vet.user.id,providerId,status:'active',scheduleCustom:false});
  const customer=await app.registerCustomer();
  const pets=await Promise.all([1,2,3,4,5].map(i=>app.createPet(customer.token,{name:'Pet'+i})));
  const book=(svc,pet=0,d=date,time='07:00',extras={})=>app.call('POST','/bookings',{token:customer.token,body:{petId:pets[pet].id,serviceId:svc,date:d,time,...(svc==='hotel23'||svc==='spa23'?{healthDeclaration:true}:{}),...extras}});
  const row=id=>state.bookings.find(b=>b.id===id);
  const confirm=id=>app.call('PATCH','/bookings/'+id+'/confirm',{token:provider.token,body:{}});
  return {app,state,provider,providerB,vet,customer,pets,book,row,confirm};
}
test('phân bổ bảo thủ theo phút, không xé nhỏ lịch, di chuyển 30 phút',()=>{
  assert.equal(chooseVet({eligible:[{vetId:'a',usedMinutes:30},{vetId:'b',usedMinutes:30}],unassignedDurations:[45]},60,90),'a');
  assert.equal(chooseVet({eligible:[{vetId:'a',usedMinutes:0},{vetId:'b',usedMinutes:0}],unassignedDurations:[60,60]},45,90),null);
  assert.equal(laneUsed([{providerId:'a',time:'07:00',minutes:90}],'b','08:30',90,30),Infinity);
  assert.equal(laneUsed([{providerId:'a',time:'07:00',minutes:60}],'b','08:30',90,30),0);
  assert.equal(laneUsed([{providerId:'b',time:'08:30',minutes:30}],'a','07:00',90,30),30);
});
test('GĐ2: tự giữ bác sĩ ngay khi đặt, song song chỉ đủ 90 phút, khung công khai khớp, không no-show trước ETA',async t=>{
  const w=await setup(t);
  const rs=await Promise.all([w.book('med45',0),w.book('med45',1),w.book('med45',2)]);
  assert.equal(rs.filter(r=>r.status===201).length,2,JSON.stringify(rs.map(r=>r.body)));
  const bookings=rs.filter(r=>r.status===201).map(r=>r.data).sort((a,b)=>a.etaTime.localeCompare(b.etaTime));
  for (const b of bookings) {assert.equal(w.row(b.id).vetId,w.vet.user.id);assert.equal(b.preferredVet,null);assert.equal((await w.confirm(b.id)).status,200);}
  assert.deepEqual(bookings.map(b=>b.etaTime),['07:00','07:45']);
  assert.equal((await w.app.call('GET','/services/med45/slots?date='+date)).data[0].available,false);
  assert.equal((await w.book('branch-med',3,date,'08:30')).status,409);
  assert.equal((await w.book('empty-med',4,next,'07:00')).body.code,'no_vet_capacity');
  w.app.clock.current=new Date(date+'T00:05:00Z');
  assert.equal((await w.app.call('PATCH','/bookings/'+bookings[1].id+'/no-show',{token:w.provider.token})).body.code,'too_early');
});
test('GĐ2: bác sĩ đã hết hạn hoặc không làm việc không được nhận; hủy giải phóng chỗ',async t=>{
  const w=await setup(t);
  const b=await w.book('med90');
  assert.equal(b.status,201,JSON.stringify(b.body));
  assert.equal((await w.app.call('PATCH','/bookings/'+b.data.id+'/cancel',{token:w.customer.token,body:{}})).status,200);
  assert.equal((await w.book('branch-med',1,date,'08:30')).status,201);
  w.vet.user.orgLicenseExpiresOn='2026-06-12';
  assert.equal((await w.book('med45',2,next)).body.code,'no_vet_capacity');
});
test('GĐ3: đổi lịch cùng cơ sở giữ ID, trả về pending, giới hạn dùng chung, bác sĩ và confirm notification cập nhật',async t=>{
  const w=await setup(t);
  const b=await w.book('med45');
  assert.equal(b.status,201);
  const id=b.data.id;
  assert.equal((await w.confirm(id)).status,200);
  const options=await w.app.call('GET','/bookings/'+id+'/reschedule-options',{token:w.customer.token});
  assert.equal(options.data.branches[0].providerId,'p23-a');
  const change=(d,time,serviceId='med45')=>w.app.call('POST','/bookings/'+id+'/reschedule',{token:w.customer.token,body:{serviceId,date:d,time}});
  assert.equal((await change(date,'07:00')).status,422);
  assert.equal((await change(next,'07:00','branch-med')).status,422);
  const r=await change(date,'08:30');
  assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.data.id,id);assert.equal(r.data.status,'pending');assert.equal(r.data.transferCount,1);
  assert.equal(w.row(id).vetId,w.vet.user.id);
  assert.equal(w.state.notifications.filter(n=>n.userId===w.vet.user.id&&n.type==='booking.rescheduled').length,1);
  assert.equal(w.state.notifications.filter(n=>n.userId===w.vet.user.id&&n.type==='booking.vet_unassigned').length,0);
  assert.equal((await w.confirm(id)).status,200);
  assert.equal(w.state.notifications.filter(n=>n.userId===w.customer.user.id&&n.type==='booking.confirmed').length,2);
  assert.equal((await change(next,'07:00')).status,200);
  assert.equal((await change(next,'10:00')).body.code,'transfer_limit');
});
test('GĐ3: lưu trú 1–30 đêm, giá tổng, công suất từng đêm, chặn trùng thú cưng; chỉ hoàn tất ngày trả',async t=>{
  const w=await setup(t);
  assert.equal((await w.book('hotel23')).status,422);
  assert.equal((await w.book('hotel23',0,date,'07:00',{checkoutDate:date})).status,422);
  const a=await w.book('hotel23',0,date,'07:00',{checkoutDate:'2026-06-15'});
  assert.equal(a.status,201,JSON.stringify(a.body));assert.equal(a.data.checkoutDate,'2026-06-15');assert.equal(a.data.priceVnd,200000);
  assert.equal((await w.book('hotel23',1,next,'08:30',{checkoutDate:'2026-06-16'})).status,409);
  assert.equal((await w.book('branch-med',0,next,'10:00')).status,409);
  const s=await w.app.call('GET','/services/hotel23/slots?date='+next+'&checkoutDate=2026-06-16');
  assert.equal(s.data.every(x=>!x.available),true);
  const ownSlots=await w.app.call('GET','/bookings/'+a.data.id+'/reschedule-slots?date='+date+'&checkoutDate=2026-06-15',{token:w.customer.token});
  assert.equal(ownSlots.status,200,JSON.stringify(ownSlots.body));
  assert.equal(ownSlots.data.some(x=>x.available),true);
  assert.equal((await w.book('hotel23',1,'2026-06-15','07:00',{checkoutDate:'2026-06-16'})).status,201);
  assert.equal((await w.app.call('DELETE','/pets/'+w.pets[0].id,{token:w.customer.token})).body.code,'pet_has_active_booking');
  assert.equal((await w.confirm(a.data.id)).status,200);
  w.app.clock.current=new Date('2026-06-14T08:00:00Z');
  assert.equal((await w.app.call('PATCH','/bookings/'+a.data.id+'/complete',{token:w.provider.token})).body.code,'too_early');
  w.app.clock.current=new Date('2026-06-15T08:00:00Z');
  assert.equal((await w.app.call('PATCH','/bookings/'+a.data.id+'/complete',{token:w.provider.token})).status,200);
});
test('GĐ3: mũi tiêm gắn lịch, chặn ghi trùng/vắng mặt; nhắc tiêm và tái khám idempotent',async t=>{
  const w=await setup(t);
  const b=await w.book('med45');
  assert.equal(b.status,201);
  assert.equal((await w.confirm(b.data.id)).status,200);
  w.app.clock.current=new Date(date+'T00:05:00Z');
  const v={vaccineName:'Vắc-xin thử nghiệm',administeredOn:date,nextDueOn:'2026-06-17'};
  const post=()=>w.app.call('POST','/vet/bookings/'+b.data.id+'/vaccinations',{token:w.vet.token,body:v});
  const vr=await post();
  assert.equal(vr.status,201,JSON.stringify(vr.body));assert.equal((await post()).body.code,'already_recorded');
  assert.equal((await w.app.call('PATCH','/bookings/'+b.data.id+'/no-show',{token:w.provider.token})).body.code,'already_recorded');
  const mr=await w.app.call('POST','/vet/bookings/'+b.data.id+'/medical-record',{token:w.vet.token,body:{subjective:'Nội dung kiểm thử',objective:'Kiểm thử',assessment:'Kiểm thử',plan:'Theo dõi',nextVisitDate:'2026-06-18'}});
  assert.equal(mr.status,201,JSON.stringify(mr.body));
  const config=w.app.config, models=w.app.models, clock=()=>w.app.clock.current;
  const notificationService=createNotificationService({models,config,clock,logger:{warn(){}}});
  const health=createHealthService({models,config,clock,notificationService});
  assert.equal((await health.sendHealthReminders()).created,2);
  assert.equal((await health.sendHealthReminders()).created,0);
  assert.equal(w.state.notifications.filter(n=>n.userId===w.customer.user.id&&n.type.startsWith('health.')).length,2);
});
test('công suất lưu trú được tính từng đêm và khoảng cuối không tính',()=>{
  assert.equal(stayFits([{date:'2026-06-13',checkoutDate:'2026-06-14'},{date:'2026-06-14',checkoutDate:'2026-06-15'}],'2026-06-13','2026-06-15',2),true);
  assert.equal(stayFits([{date:'2026-06-13',checkoutDate:'2026-06-14'}],'2026-06-14','2026-06-15',1),true);
});

test('GĐ3: lỗi ghi thông báo làm rollback đặt/đổi/xác nhận, retry không mất hay trùng',async t=>{
  const w=await setup(t);
  const notifications=w.app.models.notifications, original=notifications.insert;
  notifications.insert=async()=>{throw new Error('simulated_insert_failure');};
  const failed=await w.book('med45');
  assert.equal(failed.status,500);
  assert.equal(w.state.bookings.length,0);
  notifications.insert=original;
  const b=await w.book('med45');assert.equal(b.status,201);
  notifications.insert=async()=>{throw new Error('simulated_insert_failure');};
  assert.equal((await w.confirm(b.data.id)).status,500);
  assert.equal(w.row(b.data.id).status,'pending');
  const change=()=>w.app.call('POST','/bookings/'+b.data.id+'/reschedule',{token:w.customer.token,body:{serviceId:'med45',date:next,time:'07:00'}});
  assert.equal((await change()).status,500);
  assert.equal(w.row(b.data.id).date,date);
  assert.equal(w.state.transfers.length,0);
  notifications.insert=original;
  assert.equal((await change()).status,200);
  assert.equal((await w.confirm(b.data.id)).status,200);
  assert.equal(w.state.notifications.filter(n=>n.userId===w.customer.user.id&&n.type==='booking.confirmed').length,1);
});

test('hợp nhất: đính chính giữ bản gốc; đổi giờ giữ giá; thú lưu trú vẫn đặt được khám tại chỗ', async t => {
  const w = await setup(t);
  const stay = await w.book('hotel23', 1, date, '07:00', { checkoutDate: '2026-06-16' });
  assert.equal(stay.status, 201, JSON.stringify(stay.body));
  assert.equal((await w.book('med45', 1, next, '08:30')).status, 201);
  assert.equal((await w.book('branch-med', 1, next, '10:00')).status, 409);

  w.state.services.find(s => s.id === 'med45').priceVnd = 100000;
  const b = await w.book('med45', 0);
  w.state.services.find(s => s.id === 'med45').priceVnd = 999000;
  const moved = await w.app.call('POST', '/bookings/' + b.data.id + '/reschedule', { token: w.customer.token, body: { serviceId: 'med45', date, time: '08:30' } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(w.row(b.data.id).priceVnd, 100000);

  assert.equal((await w.confirm(b.data.id)).status, 200);
  w.app.clock.current = new Date(date + 'T09:00:00Z');
  const base = '/vet/bookings/' + b.data.id + '/medical-record';
  const soap = { subjective: 'gốc', objective: 'o', assessment: 'a', plan: 'p' };
  assert.equal((await w.app.call('POST', base, { token: w.vet.token, body: soap })).status, 201);
  const add = await w.app.call('POST', base + '/addenda', { token: w.vet.token, body: { reason: 'Ghi nhầm', content: 'đúng là X' } });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const list = await w.app.call('GET', '/pets/' + w.pets[0].id + '/medical-records', { token: w.customer.token });
  assert.equal(list.data.items[0].subjective, 'gốc');
  assert.equal(list.data.items[0].addenda[0].content, 'đúng là X');
});
