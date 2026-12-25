use std::sync::Mutex;
use serde::Serialize;
use tauri::{Emitter,Manager};
use url::Url;
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Navigation {pub nonce:String,pub view:String,pub workflow_id:Option<String>}
pub struct Links {pub pending:Mutex<Vec<Navigation>>}
impl Links {pub fn new()->Self{Self{pending:Mutex::new(vec![])}}}
// Links carry a destination only. They cannot change origins, credentials, permissions or execute work.
pub fn parse(url:&Url)->Option<Navigation>{
 if url.as_str().len()>512||url.scheme()!="sunos"||url.host_str()!=Some("open")||!url.username().is_empty()||url.password().is_some()||url.port().is_some()||url.fragment().is_some(){return None;}
 let view=url.path().strip_prefix('/')?;
 if !matches!(view,"today"|"health"|"explore"|"chat"|"workflows"|"library"|"settings"){return None;}
 let mut workflow_id=None;
 for(key,value)in url.query_pairs(){if key!="workflowId"||view!="workflows"||workflow_id.is_some(){return None;}workflow_id=Some(uuid::Uuid::parse_str(&value).ok()?.to_string());}
 Some(Navigation{nonce:uuid::Uuid::new_v4().to_string(),view:view.into(),workflow_id})
}
pub fn receive(app:&tauri::AppHandle,urls:Vec<Url>){
 let Some(state)=app.try_state::<crate::Desktop>()else{return;};
 if let Ok(mut pending)=state.links.pending.lock(){for url in urls{if pending.len()>=16{break;}if let Some(link)=parse(&url){pending.push(link);}}}
 if let Some(window)=app.get_webview_window("main"){let _=window.show();let _=window.set_focus();let _=window.emit("sunos:desktop-navigation-pending",());}
}
