package com.sun.agentfate;
import android.app.Activity;import android.os.Bundle;import android.webkit.*;
public class MainActivity extends Activity{
 protected void onCreate(Bundle b){super.onCreate(b);
  WebView w=new WebView(this);WebSettings s=w.getSettings();
  s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);
  w.setWebViewClient(new WebViewClient());
  w.loadUrl("file:///android_asset/index.html");setContentView(w);}}
