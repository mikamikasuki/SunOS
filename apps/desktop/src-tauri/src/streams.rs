use std::{collections::HashMap,sync::{Arc,Mutex},time::Duration};
use base64::{Engine,engine::general_purpose::STANDARD};
use serde_json::{json,Value};
use tokio::sync::{mpsc,Mutex as AsyncMutex};
use tokio_util::sync::CancellationToken;
use zeroize::Zeroize;
use crate::{error,Result,network::{self,Network,Request},store::{Store,hash}};

struct Transfer {upload:AsyncMutex<Option<mpsc::Sender<Vec<u8>>>>,events:AsyncMutex<mpsc::Receiver<Value>>,cancel:CancellationToken}
pub struct Streams {items:Mutex<HashMap<String,Arc<Transfer>>>}
impl Streams {pub fn new()->Self {Self{items:Mutex::new(HashMap::new())}}}
impl Drop for Streams {fn drop(&mut self){if let Ok(items)=self.items.lock(){for transfer in items.values(){transfer.cancel.cancel();}}}}
fn get(streams:&Streams,id:&str)->Result<Arc<Transfer>> {streams.items.lock().map_err(|_|error("NETWORK_BUSY"))?.get(id).cloned().ok_or_else(||error("TRANSFER_NOT_FOUND"))}
pub fn cancel(streams:&Streams,id:&str)->Result<()> {if let Some(item)=streams.items.lock().map_err(|_|error("NETWORK_BUSY"))?.remove(id){item.cancel.cancel();}Ok(())}

/** Per-transfer backpressure bounds buffered chunks, without limiting total upload/download bytes. */
pub async fn start(store:Arc<Store>,network:Arc<Network>,streams:&Streams,request:Request,has_body:bool)->Result<()> {
 network::request_path(&request.path)?;
 uuid::Uuid::parse_str(&request.id).map_err(|_|error("REQUEST_INVALID"))?;
 if request.path.split('?').next()==Some("/api/device-pairings/claim"){return Err(error("NATIVE_PAIRING_COMMAND_REQUIRED"));}
 if !matches!(request.method.as_str(),"GET"|"HEAD"|"POST"|"PATCH"|"PUT"|"DELETE")||request.body_base64.is_some(){return Err(error("REQUEST_INVALID"));}
 let config=store.config()?;let profile=store.profile()?;
 let origin=network::validate_origin(&config.server_url,false)?;
 let token=CancellationToken::new();
 {let mut cancelled=network.cancelled.lock().map_err(|_|error("NETWORK_BUSY"))?;if cancelled.remove(&request.id).is_some(){return Err(error("REQUEST_CANCELLED"));}}
 {let mut active=network.requests.lock().map_err(|_|error("NETWORK_BUSY"))?;if active.contains_key(&request.id){return Err(error("REQUEST_INVALID"));}active.insert(request.id.clone(),token.clone());}
 let (upload,rx)=mpsc::channel::<Vec<u8>>(2);let (events,received)=mpsc::channel::<Value>(2);
 let transfer=Arc::new(Transfer{upload:AsyncMutex::new(if has_body{Some(upload)}else{None}),events:AsyncMutex::new(received),cancel:token.clone()});
 match streams.items.lock() {Ok(mut items)=>{items.insert(request.id.clone(),transfer);},Err(_)=>{if let Ok(mut active)=network.requests.lock(){active.remove(&request.id);}return Err(error("NETWORK_BUSY"));}}
 tauri::async_runtime::spawn(async move {
  let work=async {
   let _connection=network.connection.read().await;
   if store.config()?.server_url!=config.server_url||store.profile()?!=profile{return Err(error("CONNECTION_CHANGED"));}
   let client=reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(10)).build().map_err(|_|error("NETWORK_INITIALIZATION_FAILED"))?;
   let mut builder=client.request(reqwest::Method::from_bytes(request.method.as_bytes()).map_err(|_|error("METHOD_DENIED"))?,format!("{}{}",origin,request.path));
   for (key,value) in &request.headers {if matches!(key.to_ascii_lowercase().as_str(),"content-type"|"accept"|"last-event-id"|"if-none-match"){builder=builder.header(key.as_str(),value.as_str());}}
   let mut saved=network::credential(&hash(origin.as_bytes()))?;
   if let Some(value)=&saved {builder=if matches!(value.kind.as_str(),"device"|"bearer"){builder.bearer_auth(&value.token)}else{builder.header("Cookie",format!("sunos_session={}",value.token))};}
   if let Some(value)=&mut saved{value.token.zeroize();}
   if has_body {let body=futures_util::stream::unfold(rx,|mut receiver|async move{receiver.recv().await.map(|chunk|(Ok::<Vec<u8>,std::io::Error>(chunk),receiver))});builder=builder.body(reqwest::Body::wrap_stream(body));}
   let mut response=builder.send().await.map_err(|_|error("NETWORK_UNAVAILABLE"))?;
   let status=response.status().as_u16();if (300..400).contains(&status)&&status!=304{return Err(error("REDIRECT_DENIED"));}
   if status==401 {store.invalidate(&profile,true)?;}else if (200..300).contains(&status)&&!matches!(request.method.as_str(),"GET"|"HEAD"){store.invalidate(&profile,false)?;}
   let mut headers=HashMap::new();for key in ["content-type","content-disposition","content-length","etag","last-modified","x-request-id","retry-after"]{if let Some(value)=response.headers().get(key).and_then(|v|v.to_str().ok()){headers.insert(key.to_owned(),value.to_owned());}}
   events.send(json!({"type":"headers","status":status,"headers":headers})).await.map_err(|_|error("REQUEST_CANCELLED"))?;
   while let Some(chunk)=response.chunk().await.map_err(|_|error("NETWORK_INTERRUPTED"))?{events.send(json!({"type":"chunk","data":STANDARD.encode(chunk)})).await.map_err(|_|error("REQUEST_CANCELLED"))?;}
   Ok(())
  };
  let outcome=tokio::select!{_=token.cancelled()=>Err(error("REQUEST_CANCELLED")),value=work=>value};
  let terminal=match outcome {Ok(())=>json!({"type":"end"}),Err(e)=>json!({"type":"error","code":e.code})};
  tokio::select!{_=token.cancelled()=>{},_=events.send(terminal)=>{}}
  if let Ok(mut active)=network.requests.lock(){active.remove(&request.id);};
 });
 Ok(())
}
pub async fn upload(streams:&Streams,id:&str,data:&str)->Result<()> {let transfer=get(streams,id)?;let bytes=STANDARD.decode(data).map_err(|_|error("REQUEST_INVALID"))?;let sender=transfer.upload.lock().await.clone().ok_or_else(||error("TRANSFER_INPUT_CLOSED"))?;tokio::select!{_=transfer.cancel.cancelled()=>Err(error("REQUEST_CANCELLED")),result=sender.send(bytes)=>result.map_err(|_|error("TRANSFER_INPUT_CLOSED"))}}
pub async fn finish(streams:&Streams,id:&str)->Result<()> {let transfer=get(streams,id)?;transfer.upload.lock().await.take();Ok(())}
pub async fn read(streams:&Streams,id:&str)->Result<Value>{let transfer=get(streams,id)?;let received=transfer.events.lock().await.recv().await;let Some(value)=received else{streams.items.lock().map_err(|_|error("NETWORK_BUSY"))?.remove(id);return Err(error("NETWORK_INTERRUPTED"));};if matches!(value["type"].as_str(),Some("end"|"error")){streams.items.lock().map_err(|_|error("NETWORK_BUSY"))?.remove(id);}Ok(value)}

/** Save a response directly to an atomic destination file selected by the user. */
pub async fn save(app:tauri::AppHandle,streams:&Streams,id:&str,name:String)->Result<bool>{
 use tauri_plugin_dialog::DialogExt;
 use tokio::io::AsyncWriteExt;
 if name.is_empty()||name.contains('/')||name.contains('\\'){return Err(error("EXPORT_INVALID"));}
 let target=tauri::async_runtime::spawn_blocking(move||app.dialog().file().set_file_name(&name).blocking_save_file()).await.map_err(|_|error("EXPORT_FAILED"))?;
 let Some(target)=target else{cancel(streams,id)?;return Ok(false);};
 let path=target.into_path().map_err(|_|error("EXPORT_INVALID"))?;
 let parent=path.parent().ok_or_else(||error("EXPORT_INVALID"))?;
 let temp=parent.join(format!(".sunos-export-{}",uuid::Uuid::new_v4()));
 let result=async {
  let headers=read(streams,id).await?;
  if headers["type"]!="headers"||!headers["status"].as_u64().is_some_and(|status|(200..300).contains(&status)){return Err(error("EXPORT_RESPONSE_REJECTED"));}
  let mut options=std::fs::OpenOptions::new();options.create_new(true).write(true);
  #[cfg(unix)] {use std::os::unix::fs::OpenOptionsExt;options.mode(0o600);}
  let file=options.open(&temp).map_err(|_|error("EXPORT_FAILED"))?;
  let mut file=tokio::fs::File::from_std(file);
  loop {let event=read(streams,id).await?;match event["type"].as_str(){
   Some("chunk")=>{let bytes=STANDARD.decode(event["data"].as_str().ok_or_else(||error("NETWORK_INTERRUPTED"))?).map_err(|_|error("NETWORK_INTERRUPTED"))?;file.write_all(&bytes).await.map_err(|_|error("EXPORT_FAILED"))?;},
   Some("end")=>break,
   Some("error")=>return Err(error(event["code"].as_str().unwrap_or("NETWORK_INTERRUPTED"))),
   _=>return Err(error("NETWORK_INTERRUPTED"))
  }}
  file.sync_all().await.map_err(|_|error("EXPORT_FAILED"))?;drop(file);
  tokio::fs::rename(&temp,&path).await.map_err(|_|error("EXPORT_FAILED"))?;Ok(true)
 }.await;
 if result.is_err(){let _=tokio::fs::remove_file(&temp).await;let _=cancel(streams,id);}result
}
