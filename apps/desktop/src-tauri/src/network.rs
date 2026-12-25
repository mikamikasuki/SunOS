use std::{collections::HashMap,sync::{Arc,Mutex},time::Duration};
use base64::{Engine,engine::general_purpose::STANDARD};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use tokio_util::sync::CancellationToken;
use url::Url;
use zeroize::Zeroize;
use crate::{error,Result,store::{Store,Config,hash}};
#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct Request {pub id:String,pub path:String,pub method:String,pub headers:HashMap<String,String>,pub body_base64:Option<String>}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct Response {pub status:u16,pub headers:HashMap<String,String>,pub body_base64:String}
pub struct Network {pub client:reqwest::Client,pub requests:Mutex<HashMap<String,CancellationToken>>,pub cancelled:Mutex<HashMap<String,i64>>,pub connection:tokio::sync::RwLock<()>}
impl Network {pub fn new()->Result<Self>{Ok(Self{client:reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(200)).build().map_err(|_|error("NETWORK_INITIALIZATION_FAILED"))?,requests:Mutex::new(HashMap::new()),cancelled:Mutex::new(HashMap::new()),connection:tokio::sync::RwLock::new(())})}}
struct RequestLease {network:Arc<Network>,id:String}
impl Drop for RequestLease {fn drop(&mut self){if let Ok(mut requests)=self.network.requests.lock(){requests.remove(&self.id);}}}
pub fn validate_origin(raw:&str,local_only:bool)->Result<String>{let url=Url::parse(raw).map_err(|_|error("ENDPOINT_INVALID"))?;let local=matches!(url.host_str(),Some("127.0.0.1"|"[::1]"|"::1"));if !url.username().is_empty()||url.password().is_some()||url.query().is_some()||url.fragment().is_some()||url.path()!="/"||url.port_or_known_default().is_none()||!(local&&url.scheme()=="http"||!local_only&&url.scheme()=="https"){return Err(error("ENDPOINT_INVALID"));}Ok(url.origin().ascii_serialization())}
pub fn local_origin(origin:&str)->bool{Url::parse(origin).ok().is_some_and(|u|matches!(u.host_str(),Some("127.0.0.1"|"[::1]"|"::1")))}
fn vault(profile:&str)->Result<keyring::Entry>{keyring::Entry::new("app.sunos.desktop",&format!("session:{profile}")).map_err(|_|error("CREDENTIAL_VAULT_UNAVAILABLE"))}
#[derive(Serialize,Deserialize)]
pub struct Credential {pub kind:String,pub token:String,pub grant:Option<Value>}
impl Drop for Credential {fn drop(&mut self){self.token.zeroize();}}
pub fn credential(profile:&str)->Result<Option<Credential>>{match vault(profile)?.get_password(){Ok(mut value)=>{let parsed=if value.starts_with('{'){serde_json::from_str(&value).map_err(|_|error("CREDENTIAL_INVALID"))?}else{Credential{kind:"session".into(),token:value.clone(),grant:None}};value.zeroize();Ok(Some(parsed))},Err(keyring::Error::NoEntry)=>Ok(None),Err(_)=>Err(error("CREDENTIAL_VAULT_LOCKED"))}}
pub fn set_credential(profile:&str,mut token:String)->Result<()> {if token.len()!=43||!token.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'||b==b'_'){token.zeroize();return Err(error("CREDENTIAL_INVALID"));}let mut encoded=json!({"kind":"session","token":token,"grant":null}).to_string();let result=vault(profile)?.set_password(&encoded).map_err(|_|error("CREDENTIAL_VAULT_LOCKED"));token.zeroize();encoded.zeroize();result}
pub fn set_bearer_credential(profile:&str,mut token:String)->Result<()> {
 if token.trim().is_empty(){token.zeroize();return Err(error("CREDENTIAL_INVALID"));}
 let mut encoded=json!({"kind":"bearer","token":token.trim(),"grant":null}).to_string();
 let result=vault(profile)?.set_password(&encoded).map_err(|_|error("CREDENTIAL_VAULT_LOCKED"));encoded.zeroize();token.zeroize();result
}
pub fn set_device_credential(profile:&str,grant:&Value)->Result<()> {let token=grant["token"].as_str().ok_or_else(||error("PAIRING_RESPONSE_INVALID"))?;if !token.starts_with("sunos_device_")||token.len()!=56||!token[13..].bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'||b==b'_'){return Err(error("PAIRING_RESPONSE_INVALID"));}let mut metadata=grant.clone();metadata.as_object_mut().ok_or_else(||error("PAIRING_RESPONSE_INVALID"))?.remove("token");let mut encoded=json!({"kind":"device","token":token,"grant":metadata}).to_string();let result=vault(profile)?.set_password(&encoded).map_err(|_|error("CREDENTIAL_VAULT_LOCKED"));encoded.zeroize();result}
pub fn forget(profile:&str)->Result<()> {match vault(profile)?.delete_credential(){Ok(())|Err(keyring::Error::NoEntry)=>Ok(()),Err(_)=>Err(error("CREDENTIAL_VAULT_LOCKED"))}}
pub fn request_path(path:&str)->Result<()> {if !path.starts_with("/api/")||path.len()>4096||path.contains('\\')||path.contains('#')||path.contains('\0')||path.split('?').next().unwrap_or("").contains('%')||path.contains("/../")||path.contains("/./")||path.contains("//"){return Err(error("API_PATH_DENIED"));}Ok(())}
fn queueable(req:&Request,body:&[u8])->Option<String>{
 let route=req.path.split('?').next()?;let parts:Vec<_>=route.split('/').collect();
 if !(req.method=="POST"&&matches!(route,"/api/journal"|"/api/tasks")||req.method=="PATCH"&&parts.len()==4&&matches!(parts[2],"journal"|"tasks")&&uuid::Uuid::parse_str(parts[3]).is_ok()){return None;}
 let raw:Value=serde_json::from_slice(body).ok()?;let id=raw.get("opId")?.as_str()?;uuid::Uuid::parse_str(id).ok()?;Some(id.to_owned())
}
pub async fn execute(store:Arc<Store>,network:Arc<Network>,config:Config,request:Request,allow_cache:bool)->Result<Response>{
 let profile=store.profile()?;execute_for_profile(store,network,config,request,allow_cache,profile).await
}
pub async fn execute_for_profile(store:Arc<Store>,network:Arc<Network>,config:Config,request:Request,allow_cache:bool,expected_profile:String)->Result<Response>{
 let _connection=network.connection.read().await;
 if store.config()?.server_url!=config.server_url{return Err(error("CONNECTION_CHANGED"));}
 request_path(&request.path)?;uuid::Uuid::parse_str(&request.id).map_err(|_|error("REQUEST_INVALID"))?;
 if !matches!(request.method.as_str(),"GET"|"HEAD"|"POST"|"PATCH"|"PUT"|"DELETE"){return Err(error("METHOD_DENIED"));}
 let origin=validate_origin(&config.server_url,false)?;let profile=store.profile()?;if profile!=expected_profile{return Err(error("CONNECTION_CHANGED"));}let credential_profile=hash(origin.as_bytes());let body=STANDARD.decode(request.body_base64.as_deref().unwrap_or("")).map_err(|_|error("REQUEST_INVALID"))?;if body.len()>50*1024*1024{return Err(error("PAYLOAD_TOO_LARGE"));}
 let token=CancellationToken::new();{let mut cancelled=network.cancelled.lock().map_err(|_|error("NETWORK_BUSY"))?;cancelled.retain(|_,at|crate::store::now()-*at<300);if cancelled.remove(&request.id).is_some(){return Err(error("REQUEST_CANCELLED"));}}{let mut active=network.requests.lock().map_err(|_|error("NETWORK_BUSY"))?;if active.len()>=32||active.contains_key(&request.id){return Err(error("NETWORK_BUSY"));}active.insert(request.id.clone(),token.clone());}
 let _lease=RequestLease{network:network.clone(),id:request.id.clone()};
 let op=queueable(&request,&body);let path=request.path.clone();let method=request.method.clone();
 // Health snapshots are read-only POSTs; include the complete request body in the cache key.
 let cache_key=if request.method=="GET"||request.path=="/api/local/session"{Some(request.path.clone())}else if request.method=="POST"&&request.path=="/api/health/snapshot"{Some(format!("{}#{}",request.path,hash(&body)))}else{None};
 // Transport id changes across retries; logical request fingerprint does not.
 let stored=json!({"path":path,"method":method,"headers":request.headers,"bodyBase64":request.body_base64});
 if let Some(id)=&op {if let Err(e)=store.enqueue(&profile,id,&stored){network.requests.lock().map_err(|_|error("NETWORK_BUSY"))?.remove(&request.id);return Err(e);}store.operation_state(&profile,id,"sending",None,None)?;}
 let result=async {
  let route=request.path.clone();let verb=request.method.clone();let request_body=body;
  if route=="/api/local/session"&&!local_origin(&origin){return Err(error("REMOTE_PAIRING_REQUIRED"));}
  let url=format!("{origin}{route}");let mut builder=network.client.request(reqwest::Method::from_bytes(verb.as_bytes()).map_err(|_|error("METHOD_DENIED"))?,&url);
  for (key,value) in &request.headers {if matches!(key.to_ascii_lowercase().as_str(),"content-type"|"accept"|"last-event-id"|"if-none-match"){builder=builder.header(key.as_str(),value.as_str());}}
  let mut saved=credential(&credential_profile)?;let device=saved.as_ref().is_some_and(|c|c.kind=="device");if let Some(value)=&saved {builder=if device||value.kind=="bearer" {builder.header("Authorization",format!("Bearer {}",value.token))}else{builder.header("Cookie",format!("sunos_session={}",value.token))};}if let Some(value)=&mut saved {value.token.zeroize();}
  let mut response=builder.body(request_body).send().await.map_err(|_|error("NETWORK_UNAVAILABLE"))?;
  let status=response.status().as_u16();if (300..400).contains(&status){return Err(error("REDIRECT_DENIED"));}
  if !device {if let Some(value)=response.headers().get(reqwest::header::SET_COOKIE).and_then(|v|v.to_str().ok()).and_then(|v|v.split(';').next()).and_then(|v|v.strip_prefix("sunos_session=")){if value.is_empty(){forget(&credential_profile)?;}else{set_credential(&credential_profile,value.to_owned())?;}}}
  let mut headers:HashMap<String,String>=HashMap::new();for key in ["content-type","content-disposition","etag","last-modified","x-request-id","retry-after"]{if let Some(v)=response.headers().get(key).and_then(|v|v.to_str().ok()){headers.insert(key.into(),v.into());}}
  let mut bytes=Vec::new();while let Some(chunk)=response.chunk().await.map_err(|_|error("NETWORK_INTERRUPTED"))?{if bytes.len()+chunk.len()>64*1024*1024{return Err(error("RESPONSE_TOO_LARGE"));}bytes.extend(chunk);}
  let type_=headers.get("content-type").cloned().unwrap_or_else(||"application/octet-stream".into());
  if status==401 {store.invalidate(&profile,true)?;} else if (200..300).contains(&status){if let Some(key)=&cache_key {if config.cache_enabled&&!route.starts_with("/api/auth/"){store.cache_put(&profile,key,status,&type_,&bytes)?;}}else{store.invalidate(&profile,false)?;}}
  Ok(Response{status,headers,body_base64:STANDARD.encode(bytes)})
 };
 let mut outcome=tokio::select!{_ = token.cancelled()=>Err(error("REQUEST_CANCELLED")),value=result=>value};
 network.requests.lock().map_err(|_|error("NETWORK_BUSY"))?.remove(&request.id);
 if let Some(id)=&op {match &outcome {Ok(response)=>{let ok=(200..300).contains(&response.status);let conflict=response.status==409;let state=if ok{"succeeded"}else if conflict{"conflict"}else{"failed"};let payload=STANDARD.decode(&response.body_base64).ok().and_then(|b|String::from_utf8(b).ok());store.operation_state(&profile,id,state,None,payload.as_deref())?;}Err(e)=>store.operation_state(&profile,id,"uncertain",Some(&e.code),None)?,}}
 if let Err(e)=&outcome {if allow_cache&&config.cache_enabled&&matches!(e.code.as_str(),"NETWORK_UNAVAILABLE"|"NETWORK_INTERRUPTED")&&cache_key.is_some(){if let Some((status,kind,bytes,at))=store.cache_get(&profile,cache_key.as_deref().unwrap_or(""))?{outcome=Ok(Response{status,headers:HashMap::from([("content-type".into(),kind),("x-sunos-offline".into(),"true".into()),("x-sunos-cached-at".into(),at.to_string())]),body_base64:STANDARD.encode(bytes)});}}}
 if op.is_some()&&outcome.is_err(){return Err(error("OPERATION_PENDING"));}
 outcome
}
