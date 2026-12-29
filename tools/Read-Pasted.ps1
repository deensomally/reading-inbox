#requires -Version 7.4
param([switch]$Check,[switch]$CheckLive,[string]$ArticleId)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$base=Join-Path $env:LOCALAPPDATA 'Reading Box'
$homeBuild=Split-Path $PSScriptRoot
$runner=Join-Path $PSScriptRoot 'paste-reading.mjs'
if((Get-FileHash -LiteralPath $runner).Hash -ne 'AFEE814A76D790B9DA6D19E5F1C11A54929BD2B1E51545F5CF604B3D6D926A29'){throw 'The paste helper differs from this release.'}
if($Check){
    $reg=@{browser=(Join-Path $PSScriptRoot 'brave.exe');profile='Example'}
    $ArticleId='22'
}else{
    $reg=Get-Content -Raw -LiteralPath "$base\startup-1\links.json" |ConvertFrom-Json
    $setup=Get-Content -Raw -LiteralPath "$base\startup-1\startup.json" |ConvertFrom-Json
    $exe=$reg.node
    if($reg.root -ine $homeBuild -or $setup.role -ne 'home' -or [IO.Path]::GetFileName($exe) -ine 'node.exe' -or !(Test-Path -LiteralPath $exe -PathType Leaf)){throw 'Use the active home installation.'}
}
function Start-PasteWorker([string]$selection,[string]$depth){
    if($Check){throw 'Fictional checks never start a live reader.'}
    if($depth -notin 'essence','brief','articles','preview','save','original'){throw 'Invalid step'}
    if($depth -in 'articles','preview','save','original'){
        $state=Get-Content -Raw -LiteralPath "$base\startup-1\status.json"|ConvertFrom-Json
        if($state.code -ne 'running' -or $state.role -ne 'home' -or !(Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort $setup.port -OwningProcess $state.reader -ErrorAction SilentlyContinue)){throw 'Home reader is offline.'}
    }
    $info=[Diagnostics.ProcessStartInfo]::new()
    $info.FileName=$exe
    $info.WorkingDirectory=$PSScriptRoot
    $info.UseShellExecute=$false
    $info.CreateNoWindow=$true
    $info.RedirectStandardOutput=$true
    $info.RedirectStandardError=$true
    $info.RedirectStandardInput=$true
    $info.StandardOutputEncoding=[Text.UTF8Encoding]::new($false)
    $info.StandardInputEncoding=[Text.UTF8Encoding]::new($false)
    foreach($name in @('NODE_OPTIONS','NODE_PATH','OPENAI_API_KEY','OLLAMA_HOST','NODE_DEBUG')){[void]$info.Environment.Remove($name)}
    if($depth -in 'articles','preview','save','original'){$info.Environment['READING_BOX_PASTE_PID']=[string]$state.reader}
    $info.ArgumentList.Add($runner)
    $info.ArgumentList.Add($depth)
    $worker=[Diagnostics.Process]::new()
    $worker.StartInfo=$info
    try{
        if(!$worker.Start()){throw 'Start failed'}
        $out=$worker.StandardOutput.ReadToEndAsync()
        $err=$worker.StandardError.ReadToEndAsync()
        $worker.StandardInput.Write($selection)
        $worker.StandardInput.Close()
        return @{worker=$worker;out=$out;err=$err;start=[datetime]::UtcNow}
    } catch {
        try{if(!$worker.HasExited){$worker.Kill()}}catch{}
        $worker.Dispose()
        throw 'Local reading unavailable'
    }
}

$form=[Windows.Forms.Form]::new()
$form.Text='Reading Box   ·   Read pasted text and save'
$form.BackColor=[Drawing.Color]::FromArgb(249,249,246)
$form.ForeColor=[Drawing.Color]::FromArgb(29,50,47)
$form.Font=[Drawing.Font]::new('Segoe UI',14,[Drawing.GraphicsUnit]::Pixel)
$form.StartPosition='CenterScreen'
$form.AutoScaleMode='None'
$form.ClientSize=[Drawing.Size]::new(724,686)
$form.MinimumSize=[Drawing.Size]::new(680,628)
$form.AutoScroll=$true
function Add-ReadingControl($kind,$left,$top,$width,$height,$label,$anchor='Top,Left'){
    $ui=New-Object -TypeName ('System.Windows.Forms.'+$kind)
    $ui.SetBounds($left,$top,$width,$height)
    $ui.Anchor=$anchor
    $ui.Text=$label
    if($kind -eq 'Label'){$ui.UseMnemonic=$false}
    $form.Controls.Add($ui)
    return $ui
}
function Set-PrimaryButton($button){
    $button.BackColor=[Drawing.Color]::FromArgb(18,84,70)
    $button.ForeColor=[Drawing.Color]::White
    $button.FlatStyle='Flat'
    $button.FlatAppearance.BorderSize=0
}
$heading=Add-ReadingControl 'Label' 24 16 538 40 'Read pasted text'
$heading.Font=[Drawing.Font]::new('Georgia',26,[Drawing.GraphicsUnit]::Pixel)
$badge=Add-ReadingControl 'Label' 562 22 134 26 'Local Qwen' 'Top,Right'
$badge.TextAlign='MiddleRight'
$caption=Add-ReadingControl 'Label' 26 56 659 25 'Choose an article missing its Essence, or use a private preview without saving.' 'Top,Left,Right'
$choice=Add-ReadingControl 'ComboBox' 26 84 414 35 '' 'Top,Left,Right'
$choice.DropDownStyle='DropDownList'
$choice.AccessibleName='Destination article'
$choice.IntegralHeight=$false
$choice.DropDownHeight=265
$choice.DropDownWidth=680
$originalButton=Add-ReadingControl 'Button' 450 79 132 34 'Open original' 'Top,Right'
Set-PrimaryButton $originalButton
$originalButton.AccessibleName='Open selected article in Brave'
$refresh=Add-ReadingControl 'Button' 590 79 106 34 'Refresh' 'Top,Right'
$identity=Add-ReadingControl 'Label' 26 118 672 44 '' 'Top,Left,Right'
$identity.AutoEllipsis=$true
$identity.AccessibleName='Destination details'
$paste=Add-ReadingControl 'TextBox' 26 163 670 182 '' 'Top,Bottom,Left,Right'
$paste.Multiline=$true
$paste.Height=182
$paste.ScrollBars='Vertical'
$paste.MaxLength=0
$paste.AcceptsReturn=$true
$paste.Font=[Drawing.Font]::new('Segoe UI',15,[Drawing.GraphicsUnit]::Pixel)
$paste.AccessibleName='Source text'
$paste.PlaceholderText='Paste the article text you can use for personal reading. Links are never opened.'
$depthChoice=Add-ReadingControl 'ComboBox' 26 364 135 35 '' 'Bottom,Left'
$depthChoice.DropDownStyle='DropDownList'
$depthChoice.AccessibleName='Summary depth'
$depthChoice.Items.AddRange([object[]]@('Essence','Brief'))
$depthChoice.SelectedIndex=0
$startButton=Add-ReadingControl 'Button' 178 356 187 39 'Summarise locally' 'Bottom,Left'
Set-PrimaryButton $startButton
$clear=Add-ReadingControl 'Button' 590 356 106 39 'Clear' 'Bottom,Right'
$status=Add-ReadingControl 'Label' 26 407 665 43 'Loading the home library…' 'Bottom,Left,Right'
$status.AccessibleName='Status'
$result=Add-ReadingControl 'TextBox' 26 452 670 124 '' 'Bottom,Left,Right'
$result.ReadOnly=$true
$result.Multiline=$true
$result.Height=124
$result.ScrollBars='Vertical'
$result.BackColor=[Drawing.Color]::White
$result.Font=[Drawing.Font]::new('Georgia',16,[Drawing.GraphicsUnit]::Pixel)
$result.AccessibleName='Checked reading'
$agree=Add-ReadingControl 'CheckBox' 26 589 454 42 'I checked the Essence and it belongs to this article.' 'Bottom,Left,Right'
$agree.AccessibleName='Confirm that this Essence belongs to the selected article'
$saveButton=Add-ReadingControl 'Button' 514 588 182 42 'Save to feed' 'Bottom,Right'
Set-PrimaryButton $saveButton
$foot=Add-ReadingControl 'Label' 26 641 672 40 'Only a saved Essence goes into your feed, labelled “From pasted text”. Reading Box does not save your pasted source. Brief stays private to this window.' 'Bottom,Left,Right'
$foot.Font=[Drawing.Font]::new('Segoe UI',13,[Drawing.GraphicsUnit]::Pixel)
$script:task=$null
$script:action=''
$script:articles=@()
$script:preview=$null
$script:loading=$false
$script:saved=$false
$timer=[Windows.Forms.Timer]::new()
$timer.Interval=175
function Get-CurrentArticle {
    if($choice.SelectedIndex -gt 0 -and $choice.SelectedIndex -le $script:articles.Count){return $script:articles[$choice.SelectedIndex-1]}
}
function Set-ReaderButtons{
    $busy=$null -ne $script:task
    $choice.Enabled=!$busy
    $refresh.Enabled=!$busy
    $paste.ReadOnly=$busy
    $depthChoice.Enabled=!$busy
    $clear.Enabled=(!$busy -or $script:action -in @('preview','essence','brief'))
    $clear.Text=if($busy -and $clear.Enabled){'Cancel'}else{'Clear'}
    $startButton.Enabled=(!$busy -and ![string]::IsNullOrWhiteSpace($paste.Text))
    $dest=Get-CurrentArticle
    $originalButton.Enabled=(!$busy -and $null -ne $dest)
    $canSave=(!$busy -and $null -ne $script:preview -and $null -ne $dest -and $depthChoice.SelectedIndex -eq 0 -and $dest.id -ceq $script:preview.id -and $dest.revision -ceq $script:preview.revision)
    $agree.Enabled=$canSave
    $saveButton.Enabled=($canSave -and $agree.Checked)
}
function Reset-CheckedReading{
    $script:preview=$null
    $agree.Checked=$false
    $result.Clear()
    Set-ReaderButtons
}
function Set-SelectionNote{
    $a=Get-CurrentArticle
    if($a){
        $identity.Text=$a.publication+'  ·  '+$a.date+'  ·  '+$a.title
        $status.Text=if($depthChoice.SelectedIndex -eq 0){'Paste the matching text, then choose Summarise locally. Review the result before saving.'}else{'Brief is for this window only. Choose Essence to save a feed preview.'}
    }else{
        $identity.Text='Private preview only. No article will be changed.'
        $status.Text='Paste text to read it here. Choose an article above to save an Essence.'
    }
}
function Set-Articles($rows){
    $script:loading=$true
    try{
        $script:articles=@($rows|Where-Object {$_ -and $_.id -and $_.revision})
        $choice.Items.Clear()
        [void]$choice.Items.Add('Private preview only')
        $selected=0
        for($i=0;$i -lt $script:articles.Count;$i++){
            $a=$script:articles[$i]
            $prefix=''
            if($ArticleId -and $a.id -ceq $ArticleId){$prefix='Selected  ·  ';$selected=$i+1}
            [void]$choice.Items.Add($prefix+$a.title+'   —   '+$a.publication+'   ·   '+$a.date)
        }
        $choice.SelectedIndex=$selected
    }finally{$script:loading=$false}
    Reset-CheckedReading
    Set-SelectionNote
}
function Stop-ReadingWorker{
    $timer.Stop()
    if($script:task){
        try{if(!$script:task.worker.HasExited){$script:task.worker.Kill()}}catch{}
        $script:task.worker.Dispose()
        $script:task=$null
    }
    Set-ReaderButtons
}
function Start-ReadingStep([string]$op,[string]$payload){
    if($script:task){return}
    $script:action=$op
    try{
        $script:task=Start-PasteWorker $payload $op
        Set-ReaderButtons
        $status.Text=switch($op){
            'original'{'Checking the selected article link…'}
            'save'{'Saving the reviewed Essence to your home feed…'}
            'articles'{'Checking for articles missing Essences…'}
            default{'Local Qwen is reading and checking your text…'}
        }
        $timer.Start()
    }catch{Stop-ReadingWorker;$status.Text='Check the home reader, then click Refresh. No pasted text has been saved.'}
}

function Get-OriginalLaunch($reply,$article){
    if(!$article -or $reply.id -cne $article.id -or $reply.revision -cne $article.revision){throw 'Wrong selection'}
    $uri=[uri]$reply.href
    if(!$uri.IsAbsoluteUri -or $uri.Scheme -cne 'https' -or !$uri.IsDefaultPort -or $uri.UserInfo -or $uri.IsLoopback){throw 'Secure original required'}
    if([IO.Path]::GetFileName([string]$reg.browser) -ine 'brave.exe' -or (!$Check -and !(Test-Path -LiteralPath $reg.browser -PathType Leaf))){throw 'Registered Brave not available'}
    $launch=[Diagnostics.ProcessStartInfo]::new()
    $launch.FileName=$reg.browser
    $launch.UseShellExecute=$false
    if($reg.profile){
        if([string]$reg.profile -notmatch '^[a-zA-Z0-9 _.-]+$'){throw 'Unknown profile'}
        $launch.ArgumentList.Add('--profile-directory='+[string]$reg.profile)
    }
    $launch.ArgumentList.Add($uri.AbsoluteUri)
    return $launch
}
function Complete-ReadingStep($op,$reply){
    if(!$reply.ok){
        if($op -eq 'save'){Reset-CheckedReading}
        $status.Text=[string]$reply.message
        return
    }
    if($op -eq 'articles'){Set-Articles $reply.articles;return}
    $dest=Get-CurrentArticle
    if($op -eq 'original'){
        try{
            $launch=Get-OriginalLaunch $reply $dest
            $browserProcess=[Diagnostics.Process]::Start($launch)
            if($browserProcess){$browserProcess.Dispose()}
            $status.Text='Opened the publisher in Brave. Copy the text you want to use, then paste it here.'
            [void]$paste.Focus()
        }catch{$status.Text='Could not open the original. Check the selected article and Brave profile.'}
        return
    }
    if($op -eq 'save'){
        if(!$reply.saved){throw 'No acknowledgement'}
        $remain=@($script:articles|Where-Object {$_.id -cne $dest.id})
        $paste.Clear()
        Set-Articles $remain
        $identity.Text='Saved  ·  '+$dest.title
        $status.Text='Essence saved to your home feed. Reopen or refresh Reading Box to see “From pasted text”.'
        return
    }
    $result.Text=$reply.lines -join ([Environment]::NewLine+[Environment]::NewLine)
    $refs=$reply.passages -join ', '
    if($op -eq 'preview' -and $dest -and $reply.token){
        $script:preview=@{id=$dest.id;revision=$dest.revision;token=$reply.token}
        $status.Text='Checked against pasted paragraph(s) '+$refs+'. Review the match and save within 10 minutes. Each non-empty line counts as a paragraph.'
    }else{$status.Text='Private reading only. Supporting paragraphs '+$refs+'. Each non-empty line counts as a paragraph.'}
    Set-ReaderButtons
}
$agree.Add_CheckedChanged({Set-ReaderButtons})
$choice.Add_SelectedIndexChanged({if(!$script:loading){Reset-CheckedReading; Set-SelectionNote}})
$depthChoice.Add_SelectedIndexChanged({Reset-CheckedReading; Set-SelectionNote})
$paste.Add_TextChanged({if(!$script:task){Reset-CheckedReading;Set-SelectionNote}})
$clear.Add_Click({Stop-ReadingWorker;Reset-CheckedReading;$paste.Clear();Set-SelectionNote;[void]$paste.Focus()})
$refresh.Add_Click({Reset-CheckedReading;Start-ReadingStep 'articles' ''})
$originalButton.Add_Click({
    $dest=Get-CurrentArticle
    if(!$dest -or $script:task){return}
    $body=@{id=$dest.id;revision=$dest.revision}|ConvertTo-Json -Compress
    Start-ReadingStep 'original' $body
})
$startButton.Add_Click({
    if([string]::IsNullOrWhiteSpace($paste.Text)){return}
    Reset-CheckedReading
    if([Text.Encoding]::UTF8.GetByteCount($paste.Text) -gt 30000){$status.Text='Choose a shorter selection. No text was cut off.';return}
    $dest=Get-CurrentArticle
    if($dest -and $depthChoice.SelectedIndex -eq 0){
        $body=@{id=$dest.id;revision=$dest.revision;text=$paste.Text}|ConvertTo-Json -Compress
        Start-ReadingStep 'preview' $body
    }else{Start-ReadingStep ($depthChoice.SelectedItem.ToLowerInvariant()) $paste.Text}
})
$saveButton.Add_Click({
    Set-ReaderButtons
    if(!$saveButton.Enabled){return}
    $body=$script:preview|ConvertTo-Json -Compress
    Start-ReadingStep 'save' $body
})
$timer.Add_Tick({
    try{
        if(!$script:task){return}
        if(!$script:task.worker.HasExited){
            if(([datetime]::UtcNow-$script:task.start).TotalSeconds -gt 160){Stop-ReadingWorker;Reset-CheckedReading;$status.Text='The request timed out. Refresh the article list to check the result.'}
            return
        }
        if($script:task.worker.ExitCode -ne 0){throw 'Worker failure'}
        $response=ConvertFrom-Json -InputObject $script:task.out.GetAwaiter().GetResult()
        $op=$script:action
        Stop-ReadingWorker
        Complete-ReadingStep $op $response
    }catch{Stop-ReadingWorker;Reset-CheckedReading;$status.Text='Unable to confirm the result. Click Refresh to check the home library.'}
})
$form.Add_FormClosing({
    if($script:task -and $script:action -eq 'save'){$_.Cancel=$true;return}
    Stop-ReadingWorker;$paste.Clear();$result.Clear();$script:preview=$null
})
Set-Articles @()
try{
    if($Check){
        $sample=@([pscustomobject]@{id='11';revision='previous';title='Test weather';publication='Dispatch';date='2026-01-12'},[pscustomobject]@{id='22';revision='current';title='Harbour';publication='Example';date='2026-12-01'})
        Set-Articles $sample
        if((Get-CurrentArticle).id -ne '22' -or $saveButton.Enabled){throw 'identity'}
        if(!$originalButton.Enabled){throw 'original disabled'}
        $launch=Get-OriginalLaunch ([pscustomobject]@{id='22';revision='current';href='https://publisher.example.org/inlet'}) (Get-CurrentArticle)
        if($launch.FileName -ne $reg.browser -or $launch.ArgumentList[$launch.ArgumentList.Count-1] -ne 'https://publisher.example.org/inlet'){throw 'launch config'}
        foreach($url in @('file:///C:/article.txt','http://example.org/page','https://127.0.0.1/','https://bad@host.example/')){
            $blocked=$false
            try{$invalidLaunch=Get-OriginalLaunch ([pscustomobject]@{id='22';revision='current';href=$url}) (Get-CurrentArticle)}catch{$blocked=$true}
            if(!$blocked){throw 'Invalid link allowed'}
        }
        $paste.Text='Fictional pasted data'
        $exampleResponse=[pscustomobject]@{ok=$true;token='placeholder';lines=@('The inlet readings may reflect wind.');passages=@(1,2)}
        Complete-ReadingStep 'preview' $exampleResponse
        if($saveButton.Enabled -or !$agree.Enabled){throw 'explicit choice'}
        $agree.Checked=$true
        if(!$saveButton.Enabled){throw 'enable'}
        $choice.SelectedIndex=1
        if($saveButton.Enabled -or $script:preview -or $result.Text){throw 'stale target'}
        Complete-ReadingStep 'preview' $exampleResponse
        $agree.Checked=$true
        $paste.Text='An edit'
        if($saveButton.Enabled -or $script:preview -or $result.Text){throw 'stale text'}
        Complete-ReadingStep 'preview' $exampleResponse
        $agree.Checked=$true
        $depthChoice.SelectedIndex=1
        if($saveButton.Enabled -or $script:preview){throw 'wrong depth'}
        $depthChoice.SelectedIndex=0
        $choice.SelectedIndex=2
        Complete-ReadingStep 'preview' $exampleResponse
        $agree.Checked=$true
        Complete-ReadingStep 'save' ([pscustomobject]@{ok=$true;saved=$true})
        if($choice.Items.Count -ne 2 -or $paste.Text -or $saveButton.Enabled -or $script:preview){throw 'clear after save'}
        if($paste.Height -lt 145 -or $result.Height -lt 100 -or !$result.ReadOnly){throw 'layout'}
        'OK Windows controls, article match, approval, edit protection and one-time save'
    }elseif($CheckLive){
        $readOnly=Start-PasteWorker '' 'articles'
        try{
            if(!$readOnly.worker.WaitForExit(20000)){throw 'home timeout'}
            $answer=ConvertFrom-Json -InputObject $readOnly.out.GetAwaiter().GetResult()
            if(!$answer.ok){throw 'home list'}
            Set-Articles $answer.articles
            $focus=Get-CurrentArticle
            if(!$ArticleId){'OK home article picker';return}
            if(!$focus -or $focus.id -cne $ArticleId -or !$focus.title -or !$focus.publication -or $saveButton.Enabled){throw 'check selection'}
            $linkCheck=Start-PasteWorker (@{id=$focus.id;revision=$focus.revision}|ConvertTo-Json -Compress) 'original'
            try{
                if(!$linkCheck.worker.WaitForExit(20000)){throw 'original timeout'}
                $record=ConvertFrom-Json -InputObject $linkCheck.out.GetAwaiter().GetResult()
                if(!$record.ok -or !$originalButton.Enabled){throw 'article link'}
                $launch=Get-OriginalLaunch $record $focus
                if($launch.FileName -ne $reg.browser){throw 'registered browser'}
            }finally{$linkCheck.worker.Dispose()}
            'OK selected article and verified its HTTPS destination and registered Brave launch without opening the site'
        }finally{$readOnly.worker.Dispose()}
    }else{
        $form.Add_Shown({$form.Activate();Start-ReadingStep 'articles' ''})
        [void]$form.ShowDialog()
    }
}finally{Stop-ReadingWorker;$timer.Dispose();$form.Dispose()}
