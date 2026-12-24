use ::client::ClientError;
use ::client::ClientRequest;
use ::client::ClientResponse;
use ::client::OperationClient;
use std::sync::Mutex;

pub(crate) struct Transport {
    pub(crate) response: Result<ClientResponse, ClientError>,
    pub(crate) requests: Mutex<Vec<ClientRequest>>,
}

impl Transport {
    pub(crate) fn response(status: u16, body: &str) -> Self {
        Self {
            response: Ok(ClientResponse::new(
                status,
                Vec::new(),
                body.as_bytes().to_vec(),
            )),
            requests: Mutex::new(Vec::new()),
        }
    }
}

impl OperationClient for Transport {
    fn execute_async<'a>(
        &'a self,
        request: &'a client::ClientRequest,
        _: &'a client::CancellationToken,
        sink: Option<&'a mut dyn client::OperationStreamSink>,
    ) -> client::OperationFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(client::ClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            self.requests.lock().unwrap().push(request.clone());
            self.response.clone()
        })
    }
}
