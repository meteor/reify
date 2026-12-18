fn main() {
    napi_build::setup();
    // Darwin otherwise embeds the build host's absolute target directory
    // as the install name in the transferable addon.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-install_name,@rpath/reify.node");
    }
}
