Pod::Spec.new do |s|
  s.name           = 'BackgroundBuild'
  s.version        = '0.1.0'
  s.summary        = 'Keeps dodi Game Studio builds running in the background'
  s.author         = 'dodi'
  s.homepage       = 'https://dodi.app'
  s.license        = 'AGPL-3.0-only'
  s.platforms      = { :ios => '17.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
  s.swift_version = '5.9'
end
