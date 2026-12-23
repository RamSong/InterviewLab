[CmdletBinding()]
param([switch]$StreamTts,[switch]$RealtimeAsr,[switch]$FlashAsr)
$ErrorActionPreference='Stop'
if(!$StreamTts){throw '请显式选择 -StreamTts（101001 短句合成）。识别复用这一条音频，不需要麦克风。'}
. (Join-Path $PSScriptRoot 'verify-services.ps1') -FindAppId
if(!$appId -or !$id -or !$secret){throw '实时验证缺少 AppID 或同账号密钥，未执行语音请求。'}
function SignedV1([string]$domain,[string]$path,[hashtable]$argsList,[string]$method,[string]$signatureField){
    $names=[string[]]$argsList.Keys
    [Array]::Sort($names,[StringComparer]::Ordinal)
    $plain=($names | ForEach-Object {$_+'='+$argsList[$_]}) -join '&'
    $encoded=($names | ForEach-Object {$_+'='+[Uri]::EscapeDataString([string]$argsList[$_])}) -join '&'
    $mac=[Security.Cryptography.HMACSHA1]::new((Bytes $secret))
    try {$signature=[Convert]::ToBase64String($mac.ComputeHash((Bytes ($method+$domain+$path+'?'+$plain))))} finally {$mac.Dispose()}
    if($signatureField){$encoded+='&'+$signatureField+'='+[Uri]::EscapeDataString($signature)}
    @{address=($domain+$path+'?'+$encoded);signature=$signature}
}
function SendWs($w,[byte[]]$buf,[Net.WebSockets.WebSocketMessageType]$type,$ct){
    $w.SendAsync([ArraySegment[byte]]::new($buf),$type,$true,$ct).GetAwaiter().GetResult()
}
function ReadWs($w,$ct){
    $b=[byte[]]::new(32768)
    $m=[IO.MemoryStream]::new()
    try{
        do{
            $q=$w.ReceiveAsync([ArraySegment[byte]]::new($b),$ct).GetAwaiter().GetResult()
            if($q.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Close){return @{type='close'}}
            if($m.Length+$q.Count -gt 2000000){throw 'Frame limit exceeded'}
            $m.Write($b,0,$q.Count)
        }until($q.EndOfMessage)
        $data=$m.ToArray()
        if($q.MessageType -eq [Net.WebSockets.WebSocketMessageType]::Text){return @{type='text';json=(ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($data)) -AsHashtable)}}
        @{type='bytes';data=$data}
    } finally {$m.Dispose()}
}
function JsonBytes($v){,(Bytes (ConvertTo-Json -InputObject $v -Compress -Depth 8))}
$w=[Net.WebSockets.ClientWebSocket]::new(); $w.Options.Proxy=$null
$ctl=[Threading.CancellationTokenSource]::new(40000)
$pcm=[IO.MemoryStream]::new()
[byte[]]$samples=@()
$sw=[Diagnostics.Stopwatch]::StartNew()
try{
    $ts=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $sid=[guid]::NewGuid().ToString()
    $tts=SignedV1 'tts.cloud.tencent.com' '/stream_wsv2' @{Action='TextToStreamAudioWSv2';AppId=$appId;SecretId=$id;Timestamp=$ts;Expired=$ts+600;SessionId=$sid;VoiceType=101001;Codec='pcm';SampleRate=16000} 'GET' 'Signature'
    $w.ConnectAsync([Uri]('wss://'+$tts.address),$ctl.Token).GetAwaiter().GetResult() | Out-Null
    $ready=$false;$done=$false;$code=0;$sent=0;$first=0
    while(!$done){
        $m=ReadWs $w $ctl.Token
        if($m.type -eq 'close'){break}
        if($m.type -eq 'text'){
            $j=$m.json
            if($j.Contains('code') -and $j.code -ne 0){$code=$j.code;break}
            if(!$ready -and $j.Contains('ready') -and $j.ready -eq 1){
                $ready=$true
                $sent=$sw.ElapsedMilliseconds
                SendWs $w (JsonBytes @{session_id=$sid;message_id=[guid]::NewGuid().ToString();action='ACTION_SYNTHESIS';data='你好，这是语音测试。'}) Text $ctl.Token | Out-Null
                SendWs $w (JsonBytes @{session_id=$sid;message_id=[guid]::NewGuid().ToString();action='ACTION_COMPLETE';data=''}) Text $ctl.Token | Out-Null
            }
            if($j.Contains('final') -and $j.final -eq 1){$done=$true}
        }else{
            if(!$first -and $m.data.Length){$first=$sw.ElapsedMilliseconds}
            $pcm.Write($m.data,0,$m.data.Length)
        }
    }
    $samples=$pcm.ToArray()
    $peak=0
    for($i=0;$i+1 -lt $samples.Length;$i+=2){$peak=[Math]::Max($peak,[Math]::Abs([long][BitConverter]::ToInt16($samples,$i)))}
    $pass=$done -and $ready -and $peak -gt 40 -and $samples.Length -gt 0 -and $samples.Length % 2 -eq 0
    Result 'tts_basic_wsv2' $(if($pass){'passed'}else{'failed'}) @{ready=$ready;final=$done;code=$code;pcmBytes=$samples.Length;peak=$peak;firstPacketMs=($first-$sent);ttsSession=$sid} $sw.ElapsedMilliseconds
    if(!$pass){$samples=@()}
}catch{
    Result 'tts_basic_wsv2' 'failed' @{exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds
}finally{$w.Dispose();$ctl.Dispose();$pcm.Dispose()}
if(!$samples.Length){
    if($RealtimeAsr){Result 'realtime' 'skipped' '无非静音测试语音'}
    if($FlashAsr){Result 'flash' 'skipped' '无非静音测试语音'}
    return
}
if($RealtimeAsr){
    $sw.Restart()
    $w=[Net.WebSockets.ClientWebSocket]::new();$w.Options.Proxy=$null
    $ctl=[Threading.CancellationTokenSource]::new(35000)
    try{
        $ts=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $aid=[guid]::NewGuid().ToString()
        $sig=SignedV1 'asr.cloud.tencent.com' ("/asr/v2/$appId") @{secretid=$id;timestamp=$ts;expired=$ts+600;nonce=[Security.Cryptography.RandomNumberGenerator]::GetInt32(1,1000000000);voice_id=$aid;voice_format=1;engine_model_type='16k_zh';needvad=1} '' 'signature'
        $w.ConnectAsync([Uri]('wss://'+$sig.address),$ctl.Token).GetAwaiter().GetResult() | Out-Null
        $ready=ReadWs $w $ctl.Token
        $code=if($ready.Contains('json') -and $ready.json.Contains('code')){$ready.json.code}else{-1}
        $resultChars=0;$final=$false;$first=0
        if($code -eq 0){
            $sent=$sw.ElapsedMilliseconds
            for($i=0;$i -lt $samples.Length;$i+=6400){
                $n=[Math]::Min(6400,$samples.Length-$i)
                $buf=[byte[]]::new($n)
                [Array]::Copy($samples,$i,$buf,0,$n)
                SendWs $w $buf Binary $ctl.Token | Out-Null
                $delay=($i+$n)/32-($sw.ElapsedMilliseconds-$sent)
                if($delay -gt 0){Start-Sleep -Milliseconds ([int]$delay)}
            }
            SendWs $w (JsonBytes @{type='end'}) Text $ctl.Token | Out-Null
            while(!$final){
                $msg=ReadWs $w $ctl.Token
                if($msg.type -eq 'close'){break}
                if($msg.type -ne 'text'){continue}
                $j=$msg.json
                if($j.Contains('code') -and $j.code -ne 0){$code=$j.code;break}
                if($j.Contains('result') -and $j.result -and $j.result.Contains('voice_text_str')){
                    $n=([string]$j.result.voice_text_str).Trim().Length
                    if($n -gt 0 -and !$first){$first=$sw.ElapsedMilliseconds}
                    if($n -gt 0 -and $j.result.slice_type -eq 2){$resultChars+=$n}
                }
                if($j.Contains('final') -and $j.final -eq 1){$final=$true}
            }
        }
        Result 'realtime' $(if($code -eq 0 -and $final -and $resultChars -gt 0){'passed'}else{'failed'}) @{code=$code;final=$final;stableChars=$resultChars;voiceId=$aid;sample='合成普通话';note='探针先发完再读，不测识别首字'} $sw.ElapsedMilliseconds
    }catch{Result 'realtime' 'failed' @{exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds}
    finally{$w.Dispose();$ctl.Dispose()}
}
if($FlashAsr){
    $sw.Restart()
    $mem=[IO.MemoryStream]::new();$bw=[IO.BinaryWriter]::new($mem)
    try{
        $bw.Write((Bytes 'RIFF'));$bw.Write([int](36+$samples.Length));$bw.Write((Bytes 'WAVEfmt '))
        $bw.Write([int]16);$bw.Write([int16]1);$bw.Write([int16]1);$bw.Write([int]16000);$bw.Write([int]32000);$bw.Write([int16]2);$bw.Write([int16]16)
        $bw.Write((Bytes 'data'));$bw.Write([int]$samples.Length);$bw.Write($samples);$bw.Flush()
        $ts=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        $sig=SignedV1 'asr.cloud.tencent.com' ("/asr/flash/v1/$appId") @{secretid=$id;timestamp=$ts;engine_type='16k_zh';voice_format='wav'} 'POST' ''
        $v=Invoke-RestMethod -Uri ('https://'+$sig.address) -Method Post -NoProxy -MaximumRedirection 0 -TimeoutSec 25 -SkipHeaderValidation -ContentType 'application/octet-stream' -Headers @{Authorization=$sig.signature} -Body $mem.ToArray()
        $n=0
        if($v.PSObject.Properties['flash_result']){foreach($x in $v.flash_result){$n+=([string]$x.text).Trim().Length}}
        Result 'flash' $(if($v.code -eq 0 -and $n -gt 0){'passed'}else{'failed'}) @{code=$v.code;visibleChars=$n;requestId=$v.request_id;sample='合成普通话'} $sw.ElapsedMilliseconds
    }catch{Result 'flash' 'failed' @{exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds}
    finally{$bw.Dispose();$mem.Dispose()}
}
