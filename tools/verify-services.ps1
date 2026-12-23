[CmdletBinding()]
param([switch]$Model,[switch]$StandardTts,[switch]$StandardAsr,[switch]$FileAsr,[switch]$ListAsync,[switch]$FindAppId)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
# Explicit smoke only. This doesn't exercise the GUI, driver or app transport.
if(!$Model -and !$StandardTts -and !$StandardAsr -and !$FileAsr -and !$ListAsync -and !$FindAppId){throw '显式选择 -Model / -StandardTts / -StandardAsr；此脚本不会自动调用。'}
$root=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$path=Join-Path $root '模型和腾讯云.txt'
$lines=@(Get-Content -LiteralPath $path -Encoding utf8)
$first=$lines[0]
function Get-Match([string]$s,[string]$pattern){
    $m=[regex]::Match($s,$pattern)
    if(!$m.Success){return ''}
    $m.Groups[1].Value.Trim()
}
$url=Get-Match $first '(https?://[^\s，；。]+)'
$key=Get-Match $first '密钥是\s*([^\s，；。]+)'
$modelId=Get-Match $first '模型先用\s*([^\s，；。]+)'
$id='';$secret=''
for($i=0;$i -lt $lines.Count-1;$i++){
    switch($lines[$i].Trim()) {
      'SecretId' {$id=$lines[$i+1].Trim()}
      'SecretKey' {$secret=$lines[$i+1].Trim()}
    }
}
function Result([string]$case,[string]$status,[object]$detail,[long]$ms=0){
    [ordered]@{case=$case;status=$status;detail=$detail;ms=$ms} | ConvertTo-Json -Compress -Depth 6 | Write-Host
}
function Bytes([string]$v){,([Text.Encoding]::UTF8.GetBytes($v))}
function HexSha([byte[]]$v){[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($v)).ToLowerInvariant()}
function HashHmac([byte[]]$k,[string]$v){
    $h=[Security.Cryptography.HMACSHA256]::new($k)
    try { ,($h.ComputeHash((Bytes $v))) } finally {$h.Dispose()}
}
function CallTC([string]$service,[string]$version,[string]$action,[object]$body){
    if(!$id -or !$secret){throw 'Tencent credentials unavailable'}
    $at=[DateTimeOffset]::UtcNow
    $time=$at.ToUnixTimeSeconds()
    $date=$at.ToString('yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)
    $domain="$service.tencentcloudapi.com"
    $contentType='application/json; charset=utf-8'
    $raw=Bytes (ConvertTo-Json -InputObject $body -Depth 5 -Compress)
    $NL=[string][char]10
    $canonical=@('POST','/','',('content-type:'+$contentType),('host:'+$domain),'','content-type;host',(HexSha $raw)) -join $NL
    $scope="$date/$service/tc3_request"
    $toSign=@('TC3-HMAC-SHA256',$time,$scope,(HexSha (Bytes $canonical))) -join $NL
    $kDate=HashHmac (Bytes ('TC3'+$secret)) $date
    $kSvc=HashHmac $kDate $service
    $kSigning=HashHmac $kSvc 'tc3_request'
    $sig=[Convert]::ToHexString((HashHmac $kSigning $toSign)).ToLowerInvariant()
    $auth="TC3-HMAC-SHA256 Credential=$id/$scope, SignedHeaders=content-type;host, Signature=$sig"
    $headers=@{Authorization=$auth;'X-TC-Action'=$action;'X-TC-Version'=$version;'X-TC-Timestamp'=[string]$time}
    $res=Invoke-RestMethod -SkipHeaderValidation -Method Post -Uri "https://$domain/" -NoProxy -MaximumRedirection 0 -TimeoutSec 25 -ContentType $contentType -Headers $headers -Body $raw
    $res.Response
}
function SafeError($er){
    if($null -eq $er){return ''}
    $p=$er.PSObject.Properties['Code']
    if($p -and [string]$p.Value -match '^[A-Za-z0-9_.]{1,65}$'){return [string]$p.Value}
    return 'CloudBusinessError'
}
$appId=''
if($FindAppId){
    $sw=[Diagnostics.Stopwatch]::StartNew()
    try{
        $cam=CallTC 'cam' '2019-01-16' 'GetUserAppId' @{}
        $err=$cam.PSObject.Properties['Error']
        if($err){Result 'app_id' 'failed' @{code=(SafeError $err.Value);requestId=$cam.RequestId} $sw.ElapsedMilliseconds}
        else{
            $appId=[string]$cam.AppId
            Result 'app_id' $(if($appId -match '^\d+$'){'passed'}else{'failed'}) @{configured=($appId -match '^\d+$');requestId=$cam.RequestId} $sw.ElapsedMilliseconds
        }
    }catch{Result 'app_id' 'failed' @{exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds}
}
if($Model){
    $sw=[Diagnostics.Stopwatch]::StartNew()
    try{
        $u=[Uri]$url
        if(!$u.IsLoopback -or $u.Query -or !$modelId -or !$key){throw 'Unexpected gateway configuration'}
        $dest=$url.TrimEnd('/')+'/chat/completions'
        $headers=@{Authorization="Bearer $key"}
        $body=Bytes (@{model=$modelId;stream=$true;messages=@(@{role='user';content='请只回复：语音测试。'})}|ConvertTo-Json -Depth 4 -Compress)
        $r=Invoke-WebRequest -Uri $dest -Method Post -ContentType 'application/json' -Headers $headers -Body $body -TimeoutSec 35 -MaximumRedirection 0 -NoProxy
        $found=0; $events=0; $mode='json'
        if([string]$r.Headers['Content-Type'] -like '*text/event-stream*'){
            $mode='sse'
            foreach($line in ($r.Content -split '\r?\n')){
                if($line -match '^data:\s*(\{.*\})$'){
                    $v=ConvertFrom-Json $Matches[1] -AsHashtable
                    $events++
                    if($v.Contains('choices') -and $v.choices.Count -and $v.choices[0].Contains('delta') -and $v.choices[0].delta.Contains('content')){$found+=([string]$v.choices[0].delta.content).Trim().Length}
                }
            }
        }else{
            $v=ConvertFrom-Json $r.Content -AsHashtable
            $found=([string]$v.choices[0].message.content).Trim().Length
        }
        Result 'model' $(if($found){'passed'}else{'failed'}) @{http=[int]$r.StatusCode;visibleChars=$found;mode=$mode;events=$events} $sw.ElapsedMilliseconds
    }catch{
        $response=$_.Exception.PSObject.Properties['Response']
        $http=if($response -and $response.Value){[int]$response.Value.StatusCode}else{0}
        Result 'model' 'failed' @{http=$http;exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds
    }
}
[byte[]]$wav=@()
if($StandardTts){
    $sw=[Diagnostics.Stopwatch]::StartNew()
    try {
        $t=CallTC 'tts' '2019-08-23' 'TextToVoice' @{Text='你好，这是语音测试。';SessionId=[guid]::NewGuid().ToString();VoiceType=101001;Codec='wav';SampleRate=16000}
        $err=$t.PSObject.Properties['Error']
        if($err){Result 'tts_basic' 'failed' @{code=(SafeError $err.Value);requestId=$t.RequestId} $sw.ElapsedMilliseconds}
        else{
            $wav=[Convert]::FromBase64String($t.Audio)
            $riff=$wav.Length -gt 44 -and [Text.Encoding]::ASCII.GetString($wav,0,4) -eq 'RIFF' -and [Text.Encoding]::ASCII.GetString($wav,8,4) -eq 'WAVE'
            $n=0; $peak=0
            for($p=12;$riff -and $p+8 -lt $wav.Length;){
                $size=[BitConverter]::ToUInt32($wav,$p+4)
                if($p+8+$size -gt $wav.Length){break}
                if([Text.Encoding]::ASCII.GetString($wav,$p,4) -eq 'data'){
                    $n=$size/2
                    for($j=$p+8;$j+1 -lt $p+8+$size;$j+=2){$peak=[Math]::Max($peak,[Math]::Abs([long][BitConverter]::ToInt16($wav,$j)))}
                    break
                }
                $p+=8+$size+($size%2)
            }
            if(!$n -or $peak -lt 40){$wav=@()}
            Result 'tts_basic' $(if($wav.Length){'passed'}else{'failed'}) @{requestId=$t.RequestId;pcmSamples=$n;peak=$peak;voiceType=101001} $sw.ElapsedMilliseconds
        }
    }catch{Result 'tts_basic' 'failed' @{exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds}
}
if($StandardAsr){
    if(!$wav.Length){Result 'sentence' 'skipped' '本次实测没有已验证的人声 WAV，未发出 ASR 请求。'}
    else{
        $sw=[Diagnostics.Stopwatch]::StartNew()
        try{
            $a=CallTC 'asr' '2019-06-14' 'SentenceRecognition' @{EngSerViceType='16k_zh';SourceType=1;VoiceFormat='wav';DataLen=$wav.Length;Data=[Convert]::ToBase64String($wav)}
            $err=$a.PSObject.Properties['Error']
            if($err){Result 'sentence' 'failed' @{code=(SafeError $err.Value);requestId=$a.RequestId} $sw.ElapsedMilliseconds}
            else{
                $text=[string]$a.Result
                Result 'sentence' $(if($text.Trim().Length){'passed'}else{'failed'}) @{requestId=$a.RequestId;visibleChars=$text.Trim().Length;sample='合成的普通话，仅验证厂商接口'} $sw.ElapsedMilliseconds
            }
        }catch{Result 'sentence' 'failed' @{exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds}
    }
}
if($ListAsync){
    $sw=[Diagnostics.Stopwatch]::StartNew()
    try {
        $q=CallTC 'asr' '2019-06-14' 'DescribeAsyncRecognitionTasks' @{}
        $err=$q.PSObject.Properties['Error']
        if($err){Result 'async_list' 'failed' @{code=(SafeError $err.Value);requestId=$q.RequestId} $sw.ElapsedMilliseconds}
        else{Result 'async_list' 'partial' @{requestId=$q.RequestId;scope='仅查列表，未启动、关闭任务或验证回调'} $sw.ElapsedMilliseconds}
    }catch{Result 'async_list' 'failed' @{exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds}
}
if($FileAsr){
    if(!$wav.Length){Result 'file' 'skipped' '缺少本轮音频，未创建任务。'}
    else {
        $sw=[Diagnostics.Stopwatch]::StartNew()
        try {
            $q=CallTC 'asr' '2019-06-14' 'CreateRecTask' @{EngineModelType='16k_zh';ChannelNum=1;ResTextFormat=0;SourceType=1;DataLen=$wav.Length;Data=[Convert]::ToBase64String($wav)}
            $err=$q.PSObject.Properties['Error']
            if($err){Result 'file' 'failed' @{code=(SafeError $err.Value);requestId=$q.RequestId} $sw.ElapsedMilliseconds}
            else{
                $task=$q.Data.TaskId;$done=$false
                foreach($ms in @(1000,1400,2100,3300,5000)){
                    Start-Sleep -Milliseconds $ms
                    $z=CallTC 'asr' '2019-06-14' 'DescribeTaskStatus' @{TaskId=$task}
                    $err=$z.PSObject.Properties['Error']
                    if($err){Result 'file' 'failed' @{code=(SafeError $err.Value);taskId=$task;requestId=$z.RequestId} $sw.ElapsedMilliseconds;$done=$true;break}
                    if($z.Data.Status -in 2,3){
                        $visible=if($z.Data.PSObject.Properties['Result']){([string]$z.Data.Result).Trim().Length}else{0}
                        Result 'file' $(if($z.Data.Status -eq 2 -and $visible){'passed'}else{'failed'}) @{cloudStatus=$z.Data.Status;visibleChars=$visible;taskId=$task;requestId=$z.RequestId;sample='合成普通话'} $sw.ElapsedMilliseconds
                        $done=$true;break
                    }
                }
                if(!$done){Result 'file' 'partial' @{taskId=$task;note='本地已停止轮询，不等于云端取消'} $sw.ElapsedMilliseconds}
            }
        }catch{Result 'file' 'failed' @{exception=$_.Exception.GetType().Name} $sw.ElapsedMilliseconds}
    }
}
