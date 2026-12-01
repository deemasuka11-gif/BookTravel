const http=require('http'),fs=require('fs'),path=require('path');
const PORT=process.env.PORT||3000, DATA=path.join(__dirname,'data.json');
function load(){try{return JSON.parse(fs.readFileSync(DATA,'utf8'))}catch{return {trips:[],bookings:[]}}}
function save(db){fs.writeFileSync(DATA,JSON.stringify(db,null,2))}
function send(res,status,data,type='application/json'){res.writeHead(status,{'Content-Type':type,'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Content-Type'});res.end(type==='application/json'?JSON.stringify(data):data)}
function body(req){return new Promise((ok,bad)=>{let s='';req.on('data',c=>s+=c);req.on('end',()=>{try{ok(s?JSON.parse(s):{})}catch(e){bad(e)}});req.on('error',bad)})}
const server=http.createServer(async(req,res)=>{try{
 if(req.method==='OPTIONS')return send(res,204,'');
 const u=new URL(req.url,'http://localhost'); const db=load();
 if(req.method==='GET'&&u.pathname==='/api/trips')return send(res,200,db.trips.map(t=>({...t,bookedSeats:t.bookedSeats||[]})));
 if(req.method==='GET'&&u.pathname==='/api/stats')return send(res,200,{trips:db.trips.length,bookings:(db.bookings||[]).length});
 if(req.method==='POST'&&u.pathname==='/api/trips'){
  const b=await body(req); if(!b.from||!b.to||!b.date||!b.dep||!b.price||!b.busReg||!b.seats)return send(res,400,{error:'Please complete all required trip fields.'});
  const trip={id:'BT-TRIP-'+Math.floor(1000+Math.random()*9000),operator:b.operator||'Mongu Express',from:b.from,to:b.to,date:b.date,dep:b.dep,arr:b.arr||'',price:Number(b.price),busReg:String(b.busReg),seats:Number(b.seats),bookedSeats:[]};
  db.trips.push(trip);save(db);return send(res,201,trip);
 }
 if(req.method==='POST'&&u.pathname==='/api/bookings'){
  const b=await body(req); const trip=db.trips.find(t=>t.id===b.tripId);
  if(!trip)return send(res,404,{error:'Trip not found.'});
  if(!b.name||!b.phone||!b.seat)return send(res,400,{error:'Please complete passenger details.'});
  trip.bookedSeats=trip.bookedSeats||[];
  const seat=Number(b.seat);
  if(!Number.isInteger(seat)||seat<1||seat>Number(trip.seats))return send(res,400,{error:'Invalid seat.'});
  if(trip.bookedSeats.includes(seat))return send(res,409,{error:'That seat has already been booked. Please choose another seat.'});
  trip.bookedSeats.push(seat);
  const booking={id:'BT-'+Math.floor(100000+Math.random()*900000),tripId:trip.id,name:String(b.name),phone:String(b.phone),seat,createdAt:new Date().toISOString()};
  db.bookings=db.bookings||[];db.bookings.push(booking);save(db);return send(res,201,{booking,trip});
 }
 if(req.method==='GET'){
  let file=u.pathname==='/'?'/operator.html':u.pathname; const p=path.normalize(path.join(__dirname,file));
  if(p.startsWith(__dirname)&&fs.existsSync(p)&&fs.statSync(p).isFile())return send(res,200,fs.readFileSync(p),path.extname(p)==='.html'?'text/html':'application/javascript');
 }
 return send(res,404,{error:'Not found'});
}catch(e){console.error(e);return send(res,500,{error:'Server error'})}});
server.listen(PORT,'0.0.0.0',()=>console.log(`BookTravel running on port ${PORT}`));
